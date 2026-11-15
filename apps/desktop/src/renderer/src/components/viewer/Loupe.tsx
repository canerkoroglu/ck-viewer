import { inside, loupeBackground, type Point, type Rect } from './logic'

const LOUPE_R = 120

/** Circular magnifier following the mouse over the image (hold L / ⇧L), `zoom` × natural pixels. */
export function Loupe({ mouse, rect, nw, nh, zoom, src }: { mouse: Point; rect: Rect; nw: number; nh: number; zoom: number; src: string }) {
  if (!inside(mouse, rect)) return null
  const bg = loupeBackground(mouse, rect, nw, nh, zoom, LOUPE_R)
  return (
    <div
      aria-hidden
      className="pointer-events-none absolute rounded-full border-2 border-white/80 shadow-[0_0_0_1px_rgba(0,0,0,0.6),0_8px_30px_rgba(0,0,0,0.6)]"
      style={{
        left: mouse.x - LOUPE_R,
        top: mouse.y - LOUPE_R,
        width: LOUPE_R * 2,
        height: LOUPE_R * 2,
        backgroundColor: '#000',
        backgroundImage: `url("${src}")`,
        backgroundRepeat: 'no-repeat',
        backgroundSize: bg.size,
        backgroundPosition: bg.position,
        imageRendering: zoom >= 2 ? 'pixelated' : 'auto'
      }}
    >
      <span className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-black/60 px-1.5 text-[10px] tabular text-white">{Math.round(zoom * 100)}%</span>
    </div>
  )
}
