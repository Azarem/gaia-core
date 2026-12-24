import type { DbPart } from './parts';
import { DbTransform } from './transforms';

/**
 * Database block definition
 * Converted from GaiaLib/Database/DbBlock.cs
 */
export class DbBlock {
  public name: string;
  public movable: boolean;
  /**
   * The code runs on over the end of a page into the next block (an instruction across $xx:7FFF/$xx:8000, or a fall-through):
   * pinnedLayout lets it keep its original location across the page; without pinnedLayout it is packed like any other block.
   */
  public crossPage?: boolean;
  /**
   * HiROM: the half of a bank the block is placed in, upper ($8000-$FFFF) or lower ($0000-$7FFF). Undefined keeps the
   * half it was found in.
   */
  public upper?: boolean;
  public group?: string;
  public scene?: string;
  public parts: DbPart[];
  public transforms?: DbTransform[];
  public postProcess?: string;
  public order?: number;
  public base?: number;
  public location: number;
  /**
   * Value of the D register in this block's code. A direct page operand `$nn` (also `($nn)`, `[$nn]`, `($nn), Y`,
   * `[$nn], Y`) is named after the mnemonic at D + nn. Overrides config.directPage; a part's own value wins.
   */
  public direct?: number;
  /**
   * Base of the slot that X or Y holds in this block's code. An indexed direct page operand (`$nn, X`, `$nn, Y`,
   * `($nn, X)`) is named after the mnemonic at D + index + nn. Without it, indexed operands keep their number.
   */
  public index?: number;
  /** Base of the slot that Y holds, when it is another kind of slot than X's (default: `index`) */
  public indexY?: number;
  //public id?: string;

  constructor(data: Partial<DbBlock>) {
    this.name = data.name ?? '';
    this.movable = data.movable ?? false;
    this.crossPage = data.crossPage ?? undefined;
    this.upper = data.upper ?? undefined;
    this.group = data.group ?? undefined;
    this.scene = data.scene ?? undefined;
    this.parts = (data.parts ?? []).sort((a, b) => {
      const orderA = a.order ?? a.start ?? 0;
      const orderB = b.order ?? b.start ?? 0;
      return orderA - orderB;
    });
    this.location = this.parts[0].start;
    this.transforms = data.transforms ?? [];
    this.postProcess = data.postProcess ?? undefined;
    this.order = data.order ?? undefined;
    this.base = data.base ?? undefined;
    this.direct = data.direct ?? undefined;
    this.index = data.index ?? undefined;
    this.indexY = data.indexY ?? undefined;
    //this.id = data.id ?? undefined;


    if(!this.name) throw new Error('Name is required');
  }
}
