declare module 'gifenc' {
  type Palette = number[][]
  export function quantize(data: Uint8ClampedArray, maxColors: number): Palette
  export function applyPalette(data: Uint8ClampedArray, palette: Palette): Uint8Array<ArrayBuffer>
  export function GIFEncoder(): {
    writeFrame(
      pixels: Uint8Array,
      width: number,
      height: number,
      options: {
        palette?: Palette
        delay: number
        dispose: number
        repeat?: number
        transparent?: boolean
        transparentIndex?: number
      },
    ): void
    finish(): void
    bytes(): Uint8Array<ArrayBuffer>
  }
}
