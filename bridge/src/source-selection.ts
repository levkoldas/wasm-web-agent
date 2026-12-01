interface Position {
  units: number;
  bytes: number;
  line: number;
  column: number;
}

function advance(text: string, position: Position, end: number): void {
  while (position.units < end) {
    const code = text.charCodeAt(position.units++);
    if (code === 10) {
      position.line += 1;
      position.column = 1;
    } else {
      position.column += 1;
    }
    if (code < 0x80) position.bytes += 1;
    else if (code < 0x800) position.bytes += 2;
    else {
      const next = text.charCodeAt(position.units);
      if (code >= 0xd800 && code <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        position.units += 1;
        position.bytes += 4;
      } else {
        position.bytes += 3;
      }
    }
  }
}

// A checkpoint just behind the caret survives nearby insertions and deletions.
// Native prefix comparison also makes it safe to reuse after undo or pasting.
export class SourceSelection {
  private prefix = "";
  private checkpoint: Position = { units: 0, bytes: 0, line: 1, column: 1 };

  measure(text: string, start: number, end: number) {
    const limit = Math.max(0, start - 128);
    const boundary = text.charCodeAt(this.checkpoint.units - 1);
    const next = text.charCodeAt(this.checkpoint.units);
    const splitsPair = boundary >= 0xd800 && boundary <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
    const reusable = this.checkpoint.units <= start && !splitsPair && text.startsWith(this.prefix);
    const position = reusable
      ? { ...this.checkpoint }
      : { units: 0, bytes: 0, line: 1, column: 1 };
    if (!reusable || limit - position.units > 256) {
      advance(text, position, limit);
      this.checkpoint = { ...position };
      this.prefix = text.slice(0, position.units);
    }
    advance(text, position, start);
    const { bytes: selectionStart, line: selectionLine, column: selectionColumn } = position;
    advance(text, position, end);
    return { selectionStart, selectionEnd: position.bytes, selectionLine, selectionColumn };
  }

  reset(): void {
    this.prefix = "";
    this.checkpoint = { units: 0, bytes: 0, line: 1, column: 1 };
  }
}
