/**
 * Copyright (c) 2016 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IRenderService } from '../services/Services';
import { IBufferService, ICoreService, IOptionsService } from '../../common/services/Services';
import { C0 } from '../../common/data/EscapeSequences';

interface IPosition {
  start: number;
  end: number;
}

/**
 * Encapsulates the logic for handling compositionstart, compositionupdate and compositionend
 * events, displaying the in-progress composition to the UI and forwarding the final composition
 * to the handler.
 */
export class CompositionHelper {
  /**
   * Whether input composition is currently happening, eg. via a mobile keyboard, speech input or
   * IME. This variable determines whether the compositionText should be displayed on the UI.
   */
  private _isComposing: boolean;
  public get isComposing(): boolean { return this._isComposing; }

  /**
   * The position within the input textarea's value of the current composition.
   */
  private _compositionPosition: IPosition;

  /**
   * Text that existed after the composing range when composition started.
   * This is used to avoid treating existing trailing text as new input.
   */
  private _compositionSuffix: string;

  private _pendingComposition?: { timer: ReturnType<typeof setTimeout>, start: number, suffix: string };
  public get isSendingComposition(): boolean { return !!this._pendingComposition; }

  /**
   * Data already sent due to keydown event.
   */
  private _dataAlreadySent: string;

  /**
   * The pending textarea change timer, if any.
   */
  private _pendingChange?: { timer: ReturnType<typeof setTimeout>, oldValue: string, keypress?: string };

  constructor(
    private readonly _textarea: HTMLTextAreaElement,
    private readonly _compositionView: HTMLElement,
    @IBufferService private readonly _bufferService: IBufferService,
    @IOptionsService private readonly _optionsService: IOptionsService,
    @ICoreService private readonly _coreService: ICoreService,
    @IRenderService private readonly _renderService: IRenderService
  ) {
    this._isComposing = false;
    this._compositionPosition = { start: 0, end: 0 };
    this._compositionSuffix = '';
    this._dataAlreadySent = '';
  }

  /**
   * Handles the compositionstart event, activating the composition view.
   */
  public compositionstart(isWindows = false): void {
    if (isWindows) {
      this.cancelTextareaChange();
    }
    this._isComposing = true;
    // It's important to use the selection here instead of textarea length to avoid conflicts with
    // screen reader mode
    const start = this._textarea.selectionStart ?? this._textarea.value.length;
    const end = this._textarea.selectionEnd ?? start;
    this._compositionPosition.start = Math.min(start, end);
    this._compositionPosition.end = Math.max(start, end);
    this._compositionSuffix = this._textarea.value.substring(this._compositionPosition.end);
    this._compositionView.textContent = '';
    this._dataAlreadySent = '';
    this._compositionView.classList.add('active');
  }

  /**
   * Handles the compositionupdate event, updating the composition view.
   * @param ev The event.
   */
  public compositionupdate(ev: Pick<CompositionEvent, 'data'>): void {
    // Mark text as LTR, direction=rtl is used in CSS so the end of the text is followed for long
    // compositions
    this._compositionView.textContent = `\u200E${ev.data}\u200E`;
    this.updateCompositionElements();
    setTimeout(() => {
      const end = this._textarea.selectionEnd ?? this._textarea.value.length;
      this._compositionPosition.end = Math.max( this._compositionPosition.start, end);
    }, 0);
  }

  /**
   * Handles the compositionend event, hiding the composition view and sending the composition to
   * the handler.
   */
  public compositionend(): void {
    this._finalizeComposition(true);
  }

  /**
   * Handles the keydown event, routing any necessary events to the CompositionHelper functions.
   * @param ev The keydown event.
   * @returns Whether the Terminal should continue processing the keydown event.
   */
  public keydown(ev: KeyboardEvent): boolean {
    if (this._isComposing || this.isSendingComposition) {
      if (ev.keyCode === 20 || ev.keyCode === 229) {
        // 20 is CapsLock, 229 is Enter
        // Continue composing if the keyCode is the "composition character"
        return false;
      }
      if (ev.keyCode === 16 || ev.keyCode === 17 || ev.keyCode === 18) {
        // Continue composing if the keyCode is a modifier key
        return false;
      }
      // Finish composition immediately. This is mainly here for the case where enter is
      // pressed and the handler needs to be triggered before the command is executed.
      this._finalizeComposition(false);
    }

    if (ev.keyCode === 229) {
      // If the "composition character" is used but gets to this point it means a non-composition
      // character (eg. numbers and punctuation) was pressed when the IME was active.
      this.deferTextareaChange();
      return false;
    }

    return true;
  }

  /**
   * Finalizes the composition, resuming regular input actions. This is called when a composition
   * is ending.
   * @param waitForPropagation Whether to wait for events to propagate before sending
   *   the input. This should be false if a non-composition keystroke is entered before the
   *   compositionend event is triggered, such as enter, so that the composition is sent before
   *   the command is executed.
   */
  private _finalizeComposition(waitForPropagation: boolean): void {
    this._compositionView.classList.remove('active');
    this._isComposing = false;

    if (!waitForPropagation) {
      // A synchronous key ends active preedit. Include any preceding unsent syllable.
      const start = this._pendingComposition?.start ?? this._compositionPosition.start;
      clearTimeout(this._pendingComposition?.timer);
      this._pendingComposition = undefined;
      this._coreService.triggerDataEvent(this._textarea.value.substring(start, this._compositionPosition.end), true);
    } else {
      // Chromium can revise the last syllable (notably Korean) after compositionend.
      // Keep the earliest unsent range if several commits land within one task.
      this._pendingComposition ??= {
        start: this._compositionPosition.start,
        suffix: this._compositionSuffix,
        timer: setTimeout(() => this._sendPendingComposition(), 0)
      };
    }
  }

  private _sendPendingComposition(): void {
    if (!this._pendingComposition) {
      return;
    }
    const { timer, start, suffix } = this._pendingComposition;
    clearTimeout(timer);
    this._pendingComposition = undefined;
    const value = this._textarea.value;
    // Exclude existing screen reader text and any new preedit, but include
    // punctuation typed after compositionend. Skip previously sent data (#3191).
    const end = this._isComposing ? this._compositionPosition.start :
      suffix && value.endsWith(suffix) ? value.length - suffix.length : value.length;
    const text = value.slice(start + this._dataAlreadySent.length, end);
    if (text) {
      this._coreService.triggerDataEvent(text, true);
    }
  }

  /** Windows can deliver another key or blur before the compositionend timer. */
  public flushPendingInput(continuingIme = false): string {
    // A following IME key can still revise the last syllable (e.g. Korean).
    if (!continuingIme && !this._isComposing) {
      this._sendPendingComposition();
    }
    return this._flushTextareaChange();
  }

  /** A direct input event supplied the edit, so a later diff would send it again. */
  public cancelTextareaChange(): void {
    if (this._pendingChange) {
      clearTimeout(this._pendingChange.timer);
      this._pendingChange = undefined;
    }
  }

  /**
   * Apply any changes made to the textarea after the current event chain is allowed to complete.
   * This should be called when not currently composing but a keydown event with the "composition
   * character" (229) is triggered, in order to allow non-composition text to be entered when an
   * IME is active.
   */
  public deferTextareaChange(keypress?: string): void {
    this._pendingChange ??= {
      oldValue: this._textarea.value,
      timer: setTimeout(() => this._flushTextareaChange(), 0)
    };
    if (keypress) {
      // The insertText event may arrive in a later task. Only resort to
      // the partial keypress at keyup, blur or the next keydown.
      clearTimeout(this._pendingChange.timer);
      this._pendingChange.keypress = (this._pendingChange.keypress ?? '') + keypress;
    }
  }

  /** Finish an unreported edit before a later key can replace its snapshot. */
  private _flushTextareaChange(): string {
    if (!this._pendingChange) {
      return '';
    }
    const { oldValue, keypress } = this._pendingChange;
    this.cancelTextareaChange();
    if (this._isComposing) {
      return '';
    }
    const newValue = this._textarea.value;
    const diff = newValue.replace(oldValue, '');
    this._dataAlreadySent = diff;
    if (newValue.length > oldValue.length) {
      this._coreService.triggerDataEvent(diff, true);
    } else if (newValue.length < oldValue.length) {
      this._coreService.triggerDataEvent(C0.DEL, true);
    } else if (newValue !== oldValue) {
      this._coreService.triggerDataEvent(newValue, true);
    } else if (keypress) {
      // A keypress may carry only the high surrogate of a later edit.
      const fallback = keypress.replace(/[\uD800-\uDFFF]/gu, '');
      if (fallback) {
        this._coreService.triggerDataEvent(fallback, true);
      }
      return fallback;
    }
    return '';
  }

  /**
   * Positions the composition view on top of the cursor and the textarea just below it (so the
   * IME helper dialog is positioned correctly).
   * @param dontRecurse Whether to use setTimeout to recursively trigger another update, this is
   *   necessary as the IME events across browsers are not consistently triggered.
   */
  public updateCompositionElements(dontRecurse?: boolean): void {
    if (!this._isComposing) {
      return;
    }

    if (this._bufferService.buffer.isCursorInViewport) {
      const cursorX = Math.min(this._bufferService.buffer.x, this._bufferService.cols - 1);

      const cellHeight = this._renderService.dimensions.css.cell.height;
      const cursorTop = this._bufferService.buffer.y * this._renderService.dimensions.css.cell.height;
      const cursorLeft = cursorX * this._renderService.dimensions.css.cell.width;

      this._compositionView.style.left = cursorLeft + 'px';
      this._compositionView.style.top = cursorTop + 'px';
      this._compositionView.style.height = cellHeight + 'px';
      this._compositionView.style.lineHeight = cellHeight + 'px';
      this._compositionView.style.fontFamily = this._optionsService.rawOptions.fontFamily;
      this._compositionView.style.fontSize = this._optionsService.rawOptions.fontSize + 'px';
      // Limit the composition view width to the space between the cursor and
      // the terminal's right edge, preventing it from overflowing the terminal.
      const maxWidth = this._bufferService.cols * this._renderService.dimensions.css.cell.width - cursorLeft;
      this._compositionView.style.maxWidth = maxWidth + 'px';
      this._compositionView.style.overflow = 'hidden';
      this._compositionView.style.direction = 'rtl';
      // Sync the textarea to the exact position of the composition view so the IME knows where the
      // text is.
      const compositionViewBounds = this._compositionView.getBoundingClientRect();
      this._textarea.style.left = cursorLeft + 'px';
      this._textarea.style.top = cursorTop + 'px';
      // Ensure the text area is at least 1x1, otherwise certain IMEs may break
      this._textarea.style.width = Math.max(compositionViewBounds.width, 1) + 'px';
      this._textarea.style.height = Math.max(compositionViewBounds.height, 1) + 'px';
      this._textarea.style.lineHeight = compositionViewBounds.height + 'px';
    }

    if (!dontRecurse) {
      setTimeout(() => this.updateCompositionElements(true), 0);
    }
  }
}
