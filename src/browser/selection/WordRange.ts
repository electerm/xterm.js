/**
 * Copyright (c) 2026 The xterm.js authors. All rights reserved.
 * @license MIT
 */

import { IBuffer, IBufferLine } from '../../common/buffer/Types';
import { IBufferRange } from '../Types';

const HAN = /^\p{Script=Han}/u;
const IDENTIFIER = /^[\p{Script=Latin}0-9_]/u;
// Unicode spaces, Chinese sentence punctuation and fullwidth ASCII punctuation.
const WORD_BREAK = /^[\s·—…‘’“”\u3001-\u3003\u3008-\u3011\u3014-\u301F\u3030\uFE10-\uFE19\uFE30-\uFE6B\uFF01-\uFF0F\uFF1A-\uFF20\uFF3B-\uFF40\uFF5B-\uFF65]/u;

/**
 * Scan buffer cells directly. A wide glyph has a trailing cell with width zero,
 * and a single cell can contain several UTF-16 code units. Neither changes the
 * boundaries of the glyph. The returned end column is exclusive.
 */
export function getWordRange(buffer: IBuffer, cols: number, column: number, row: number, separators: string, mode: 'word' | 'doubleClick' | 'rightClick'): IBufferRange | undefined {
  if (row < 0 || row >= buffer.lines.length || column < 0 || column >= cols) {
    return undefined;
  }
  const line = buffer.lines.get(row);
  if (!line || column >= line.length) {
    return undefined;
  }
  if (column > 0 && line.getWidth(column) === 0) {
    column--;
  }
  const char = line.getString(column) || ' ';
  const space = char === ' ';
  const punctuation = !space && WORD_BREAK.test(char);
  if (mode === 'word' && (space || punctuation || separators.includes(char))) {
    return undefined;
  }
  if (mode === 'rightClick' && !char.trim()) {
    return undefined;
  }

  const start = { x: column, y: row };
  const end = { x: column + Math.max(1, line.getWidth(column)), y: row };
  if (punctuation) {
    return { start, end };
  }

  function canExtend(current: string, next: string): boolean {
    if (space) {
      return !next || next === ' ';
    }
    if (!next || separators.includes(next) || (next !== ' ' && WORD_BREAK.test(next))) {
      return false;
    }
    return !(HAN.test(current) && IDENTIFIER.test(next) || IDENTIFIER.test(current) && HAN.test(next));
  }

  // A wide glyph that cannot fit at the right margin leaves an empty padding
  // cell behind. Skip only this cell, never a printed space or a wide tail.
  function hasPadding(before: IBufferLine, after: IBufferLine): boolean {
    return after.getWidth(0) === 2 && before.getWidth(cols - 1) === 1 && !before.getString(cols - 1);
  }

  let current = char;
  let left = line;
  while (start.x > 0 || (!space && left.isWrapped && start.y > 0)) {
    const y = start.x > 0 ? start.y : start.y - 1;
    const previous = buffer.lines.get(y);
    if (!previous) {
      break;
    }
    let x = (start.x || cols) - 1;
    if (start.x === 0 && hasPadding(previous, left)) {
      x--;
    }
    if (x > 0 && previous.getWidth(x) === 0) {
      x--;
    }
    const next = previous.getString(x);
    if (!canExtend(current, next)) {
      break;
    }
    start.x = x;
    start.y = y;
    left = previous;
    current = next;
  }

  current = char;
  let right = line;
  while (true) {
    let following = right;
    let x = end.x;
    let y = end.y;
    if (!space && x >= cols - 1 && y + 1 < buffer.lines.length) {
      const below = buffer.lines.get(y + 1);
      if (below?.isWrapped && (x === cols || hasPadding(right, below))) {
        following = below;
        x = 0;
        y++;
      }
    }
    if (x >= cols || x >= following.length) {
      break;
    }
    const next = following.getString(x);
    if (!canExtend(current, next)) {
      break;
    }
    end.x = x + Math.max(1, following.getWidth(x));
    end.y = y;
    right = following;
    current = next;
  }
  return { start, end };
}
