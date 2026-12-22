export class TypedNumber {
  value: number;
  size: number;
  isDelimiter?: boolean;

  constructor(value: number, size: number, isDelimiter?: boolean) {
    this.value = value;
    this.size = size;
    this.isDelimiter = isDelimiter;
  }
}

export class Byte extends TypedNumber {
  constructor(value: number, isDelimiter?: boolean) {
    super(value & 0xFF, 1, isDelimiter);
  }
}

/**
 * A direct page operand whose WRAM address is known (D, and for indexed modes the slot base, set in config.json or
 * blocks.json). The extractor names it after the mnemonic at `address` and writes `$D_name`.
 */
export class DirectByte extends Byte {
  address: number;
  /** Mnemonic chosen for it (set while resolving the chunk's names); undefined: written as a number */
  label?: string;

  constructor(value: number, address: number) {
    super(value);
    this.address = address;
  }
}

export class Word extends TypedNumber {
  constructor(value: number, isDelimiter?: boolean) {
    super(value & 0xFFFF, 2, isDelimiter);
  }
}

export class Long extends TypedNumber {
  constructor(value: number) {
    super(value & 0xFFFFFF, 3);
  }
}