// gifenc ships without types: just the parts used here.
declare module 'gifenc' {
  export type Palette = number[][]

  export interface FrameOptions {
    palette?: Palette
    /** Milliseconds; stored in hundredths of a second. */
    delay?: number
    /** -1 plays once, 0 loops forever, n repeats n more times. Read from the first frame. */
    repeat?: number
    transparent?: boolean
    transparentIndex?: number
    /** GIF disposal method: 1 keeps the frame on screen under the next one. */
    dispose?: number
  }

  export interface Encoder {
    writeFrame(index: Uint8Array, width: number, height: number, opts?: FrameOptions): void
    finish(): void
    bytesView(): Uint8Array
    /** The byte buffer alone: resetting it lets the encoder stream frame by frame. */
    readonly stream: { reset(): void }
  }

  export function GIFEncoder(opts?: { initialCapacity?: number; auto?: boolean }): Encoder
  export function quantize(rgba: Uint8Array | Uint8ClampedArray, maxColors: number, opts?: { format?: 'rgb565' | 'rgb444' | 'rgba4444' }): Palette
}
