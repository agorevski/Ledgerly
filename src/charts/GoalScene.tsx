import type { ReactNode } from 'react'
import type { GoalScene as Scene } from '../core/types'
import { clamp, cx, useSize, useSvgId } from './common'

export interface GoalSceneProps {
  scene: Scene
  /** Dark gradient behind white text. Default: on, except at thumbnail size. */
  scrim?: boolean
  /** Decorative unless a title is given. */
  title?: string
  className?: string
}

/** Repeatable pseudo-random numbers, so artwork is identical on every render. */
const random = (seed: number) => () => {
  seed = (seed * 16807) % 2147483647
  return seed / 2147483647
}
const scatter = <T,>(seed: number, n: number, f: (r: () => number, i: number) => T) => {
  const r = random(seed)
  return Array.from({ length: n }, (_, i) => f(r, i))
}

type Url = (name: string) => string
const Grad = ({ id, stops, x2 = 0, y2 = 1 }: { id: string; stops: [number, string, number?][]; x2?: number; y2?: number }) => (
  <linearGradient id={id} x1="0" y1="0" x2={x2} y2={y2}>
    {stops.map(([o, c, a]) => <stop key={o} offset={o} stopColor={c} stopOpacity={a} />)}
  </linearGradient>
)
const Glow = ({ id, color, a = 0.8 }: { id: string; color: string; a?: number }) => (
  <radialGradient id={id}>
    <stop offset="0" stopColor={color} stopOpacity={a} />
    <stop offset="1" stopColor={color} stopOpacity="0" />
  </radialGradient>
)
const Sky = ({ fill }: { fill: string }) => <rect width="800" height="500" fill={fill} />
const Cloud = ({ x, y, s = 1, fill = '#fff', o = 0.7 }: { x: number; y: number; s?: number; fill?: string; o?: number }) => (
  <path transform={`translate(${x} ${y}) scale(${s})`} fill={fill} opacity={o} d="M-60 14a14 14 0 0 1 6-27 22 22 0 0 1 38-13 28 28 0 0 1 50 6 18 18 0 0 1 24 17 9 9 0 0 1 0 17Z" />
)
const Pine = ({ x, y, h, fill, shade }: { x: number; y: number; h: number; fill: string; shade?: string }) => (
  <g transform={`translate(${x} ${y}) scale(${h / 100})`}>
    <rect x="-4" y="-12" width="8" height="14" fill="#3a2c2a" />
    <path d="M0-100 17-66H9L26-38H15L34-8H-34L-15-38H-26L-9-66H-17Z" fill={fill} />
    {shade && <path d="M0-100 17-66H9L26-38H15L34-8H4Z" fill={shade} />}
  </g>
)

interface Art { focus: [x: number, y: number, size: number]; draw: (u: Url, id: (n: string) => string) => ReactNode }

const Pagoda = ({ x, y }: { x: number; y: number }) => (
  <g transform={`translate(${x} ${y})`}>
    <path d="M-2-262h4v64h-4zM-6-236h12v4H-6zM-5-226h10v4H-5zM-6-216h12v4H-6z" fill="#e2b25c" />
    {[0, 1, 2, 3, 4].map((i) => {
      const w = 74 - i * 9
      const b = -i * 41
      return (
        <g key={i} transform={`translate(0 ${b})`}>
          <rect x={-w * 0.62} y="-24" width={w * 1.24} height="26" fill="#b8433c" />
          <rect x={w * 0.2} y="-24" width={w * 0.42} height="26" fill="#93323a" />
          {[-0.4, -0.08, 0.24].map((k) => <rect key={k} x={w * k} y="-18" width={w * 0.16} height="16" rx="1" fill="#ffd68c" />)}
          <rect x={-w * 0.74} y="-1" width={w * 1.48} height="4" fill="#7c2b35" />
          <path d={`M${-w - 6}-22Q${-w * 0.66}-26 ${-w * 0.5}-42H${w * 0.5}Q${w * 0.66}-26 ${w + 6}-22L${w}-17Q0-23 ${-w}-17Z`} fill="#3c3350" />
          <path d={`M${w * 0.1}-42H${w * 0.5}Q${w * 0.66}-26 ${w + 6}-22L${w}-17Q${w * 0.5}-20 ${w * 0.14}-20.5Z`} fill="#2c2540" />
        </g>
      )
    })}
    <path d="M-66 3H66L74 14H-74Z" fill="#6b5b76" />
  </g>
)

const Blossom = ({ seed, cx: x, cy: y, rx, ry, n }: { seed: number; cx: number; cy: number; rx: number; ry: number; n: number }) => (
  <>
    {scatter(seed, n, (r, i) => {
      const a = r() * 6.283
      const d = Math.sqrt(r())
      return <circle key={i} cx={x + Math.cos(a) * d * rx} cy={y + Math.sin(a) * d * ry} r={9 + r() * 10} fill={['#e58aa4', '#f0a7b8', '#f7c5cf', '#fde3e4'][Math.min(3, Math.floor((i / n) * 4))]} />
    })}
  </>
)

const Palm = ({ x, y, h, lean }: { x: number; y: number; h: number; lean: number }) => {
  const [tx, ty] = [x + lean, y - h]
  return (
    <g>
      <path d={`M${x - 8} ${y}Q${x - 2} ${y - h * 0.6} ${tx - 3} ${ty}h7Q${x + 10} ${y - h * 0.55} ${x + 9} ${y}Z`} fill="#8a5f43" />
      <path d={`M${x + 2} ${y}Q${x + 5} ${y - h * 0.6} ${tx + 1} ${ty}h3Q${x + 10} ${y - h * 0.55} ${x + 9} ${y}Z`} fill="#6b4734" />
      <g transform={`translate(${tx} ${ty})`}>
        {[[-168, 1, '#1d6b58'], [-12, 1, '#1d6b58'], [-140, 0.95, '#2a8a6a'], [-42, 0.98, '#2a8a6a'], [160, 0.86, '#1a5f50'], [22, 0.88, '#1a5f50'], [-92, 0.74, '#37a07a']].map(([a, s, c]) => (
          <path key={a} transform={`rotate(${a}) scale(${s} ${Math.abs(Number(a)) > 90 ? -s : s})`} fill={c as string} d="M0 0Q42-26 88-2 98 5 104 22 88 12 80 13L78 21 66 11 60 19 50 8 42 14 34 4 24 8Z" />
        ))}
        <circle cx="-5" cy="6" r="6" fill="#5d3d2c" /><circle cx="6" cy="7" r="6" fill="#724b35" />
      </g>
    </g>
  )
}

const Cap = ({ x, y, s, r, c = '#26304f', d = '#1b2340' }: { x: number; y: number; s: number; r: number; c?: string; d?: string }) => (
  <g transform={`translate(${x} ${y}) rotate(${r}) scale(${s})`}>
    <path d="M-44 6V34Q0 58 44 34V6L0 24Z" fill={d} />
    <path d="M-44 6V34Q-24 45 0 46V24Z" fill={c} opacity=".7" />
    <path d="M0-30 92 2 0 36-92 2Z" fill={c} />
    <path d="M0-30 92 2 0 36Z" fill="#fff" opacity=".07" />
    <path d="M-92 2 0 36 92 2V7L0 42-92 7Z" fill={d} />
    <path d="M0 2Q40 6 66 14V48" fill="none" stroke="#f0b94d" strokeWidth="4" strokeLinecap="round" />
    <circle cx="0" cy="2" r="5" fill="#f0b94d" /><path d="M61 46h10l4 30q-9 5-18 0Z" fill="#f0b94d" />
  </g>
)

const ART: Record<Scene, Art> = {
  japan: {
    focus: [452, 190, 350],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('sky')} stops={[[0, '#6a6296'], [0.32, '#b98aa8'], [0.56, '#f2b9a2'], [0.72, '#fbdcb4']]} />
          <Grad id={id('fuji')} stops={[[0, '#6d74ab'], [1, '#b697b4']]} />
          <Grad id={id('mist')} stops={[[0, '#fbdcc4', 0], [0.6, '#fbdcc4', 0.75], [1, '#fbdcc4', 0]]} />
          <Glow id={id('sun')} color="#fff2d2" a={0.6} />
        </defs>
        <Sky fill={u('sky')} />
        <circle cx="236" cy="170" r="150" fill={u('sun')} />
        <circle cx="236" cy="170" r="54" fill="#fff3da" />
        <Cloud x={120} y={92} s={0.9} fill="#f7cdbd" o={0.5} /><Cloud x={690} y={80} s={1.1} fill="#e9b7bb" o={0.45} />
        <path d="M70 372C210 330 300 210 356 122Q382 108 412 122C470 212 560 330 730 372Z" fill={u('fuji')} />
        <path d="M412 122C470 212 560 330 730 372H470C430 300 404 200 390 114Q402 116 412 122Z" fill="#565c94" opacity=".35" />
        <path d="M356 122Q382 108 412 122 432 153 452 182L436 176 424 200 406 178 390 214 374 180 356 202 344 178 318 184Q338 152 356 122Z" fill="#fff8f2" />
        <path d="M390 114Q402 116 412 122 432 153 452 182L436 176 424 200 406 178 398 196Z" fill="#d9d3e6" />
        <rect y="270" width="800" height="110" fill={u('mist')} />
        <path d="M0 356Q90 312 190 346T400 340 610 334 800 350V500H0Z" fill="#7b6a92" />
        {scatter(5, 30, (r, i) => <circle key={i} cx={i * 28} cy={352 + r() * 8} r={14 + r() * 12} fill="#6a5a84" />)}
        <Pagoda x={556} y={362} />
        <path d="M0 392Q160 350 330 380T640 366 800 384V500H0Z" fill="#463c62" />
        <path d="M0 440Q220 396 440 428T800 420V500H0Z" fill="#312a4b" />
        <path d="M-10 60Q70 66 128 30T250 14" fill="none" stroke="#4a3342" strokeWidth="9" strokeLinecap="round" />
        <path d="M100 48Q136 74 168 78M190 20Q222 44 262 46" fill="none" stroke="#4a3342" strokeWidth="5" strokeLinecap="round" />
        <Blossom seed={11} cx={60} cy={46} rx={78} ry={34} n={42} /><Blossom seed={23} cx={190} cy={36} rx={74} ry={34} n={44} />
        <Blossom seed={41} cx={676} cy={366} rx={52} ry={30} n={34} /><Blossom seed={53} cx={452} cy={376} rx={40} ry={20} n={24} />
        {scatter(77, 16, (r, i) => <ellipse key={i} cx={100 + r() * 640} cy={110 + r() * 250} rx="5" ry="2.6" fill="#fbd3d8" opacity=".85" transform={`rotate(${r() * 90} ${400} ${200})`} />)}
      </>
    ),
  },
  lighthouse: {
    focus: [520, 178, 330],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('sky')} stops={[[0, '#13284a'], [0.35, '#28527a'], [0.6, '#6d8fa0'], [0.68, '#e3b48c']]} />
          <Grad id={id('sea')} stops={[[0, '#3f7f8c'], [0.35, '#1f5568'], [1, '#0d2b3e']]} />
          <Grad id={id('beam')} x2={1} y2={0} stops={[[0, '#ffe9a8', 0], [1, '#ffe9a8', 0.75]]} />
          <Grad id={id('beam2')} x2={1} y2={0} stops={[[0, '#ffe9a8', 0.7], [1, '#ffe9a8', 0]]} />
          <Glow id={id('lamp')} color="#ffe9a8" />
          <Glow id={id('moon')} color="#dfeaf2" a={0.35} />
        </defs>
        <Sky fill={u('sky')} />
        {scatter(9, 60, (r, i) => <circle key={i} cx={r() * 800} cy={r() * 200} r={0.7 + r() * 1.3} fill="#fff" opacity={0.35 + r() * 0.6} />)}
        <circle cx="196" cy="104" r="96" fill={u('moon')} />
        <path d="M196 70a34 34 0 1 0 32 46 28 28 0 0 1-32-46Z" fill="#f4f1e2" />
        <Cloud x={330} y={236} s={1.2} fill="#d6a99a" o={0.55} /><Cloud x={80} y={262} s={1} fill="#c99f98" o={0.5} /><Cloud x={720} y={246} s={0.9} fill="#d6a99a" o={0.45} />
        <path d="M0 326Q90 296 190 322T330 334H0Z" fill="#47697f" />
        <rect y="332" width="800" height="168" fill={u('sea')} />
        {scatter(31, 34, (r, i) => {
          const y = 340 + r() * 130
          const w = 14 + r() * 46
          const x = r() * 780
          return <path key={i} d={`M${x} ${y}q${w / 2}-4 ${w} 0`} stroke={y < 370 ? '#f0cfa4' : '#8fc0c4'} strokeWidth="2" fill="none" opacity=".5" strokeLinecap="round" />
        })}
        <path d="M518 98 0 34V190L518 112Z" fill={u('beam')} />
        <path d="M546 98 800 62V160L546 112Z" fill={u('beam2')} />
        <path d="M372 372Q392 338 440 336 462 316 512 318 580 306 622 332 676 334 704 366 736 372 760 400L800 500H330Z" fill="#33404e" />
        <path d="M440 336Q462 316 512 318 580 306 622 332 676 334 704 366 640 350 600 356 520 336 440 336Z" fill="#5d7a5f" />
        <path d="M372 372Q392 338 440 336 430 366 452 392 420 420 430 500H330Z" fill="#273340" />
        <g>
          <rect x="586" y="288" width="62" height="42" fill="#efe6d6" /><rect x="622" y="288" width="26" height="42" fill="#cbbfb2" />
          <path d="M578 290 616 262 656 290Z" fill="#b44a3e" /><rect x="597" y="302" width="14" height="14" fill="#ffdc8a" />
        </g>
        <path d="M506 138H558L572 326H492Z" fill="#f6efe3" />
        <path d="M503.300 174H560.700L564.300 222H499.700ZM496.100 270H567.900L571.500 318H492.500Z" fill="#cf5546" />
        <path d="M538 138H558L572 326H540Z" fill="#1c2b3e" opacity=".2" />
        <path d="M526 326v-22a10 10 0 0 1 20 0v22Z" fill="#3b2f36" />
        <rect x="528" y="190" width="9" height="15" rx="4.500" fill="#2f3b4c" /><rect x="528" y="240" width="9" height="15" rx="4.500" fill="#2f3b4c" />
        <rect x="496" y="128" width="72" height="9" rx="2" fill="#27313f" />
        <path d="M498 128v-12h68v12M515 116v12M532 116v12M549 116v12" stroke="#27313f" strokeWidth="2.500" fill="none" />
        <circle cx="532" cy="106" r="74" fill={u('lamp')} />
        <rect x="514" y="86" width="36" height="42" fill="#fff0b8" />
        <path d="M514 86v42M526 86v42M538 86v42M550 86v42" stroke="#27313f" strokeWidth="2.500" />
        <path d="M506 88Q512 64 532 60 552 64 558 88Z" fill="#cf5546" /><path d="M532 60Q552 64 558 88H536Z" fill="#a63f38" />
        <path d="M530 46h4v16h-4z" fill="#27313f" /><circle cx="532" cy="45" r="4" fill="#27313f" />
        <path d="M330 420q30-14 56 0t52-2 40 8M690 404q22-10 44 2t60-2" stroke="#d8ecec" strokeWidth="4" fill="none" opacity=".7" strokeLinecap="round" />
      </>
    ),
  },
  car: {
    focus: [424, 230, 340],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('sky')} stops={[[0, '#5fa8c4'], [0.4, '#a9d3d0'], [0.62, '#fbe3b4']]} />
          <Grad id={id('sea')} stops={[[0, '#7cc3c6'], [1, '#3b8fa3']]} />
          <Grad id={id('body')} stops={[[0, '#f4805f'], [0.55, '#e2593f'], [1, '#b93f33']]} />
          <Grad id={id('glass')} x2={1} stops={[[0, '#d8f0ee'], [0.5, '#7fb2ba'], [1, '#47808d']]} />
          <Glow id={id('sun')} color="#fff3cf" />
        </defs>
        <Sky fill={u('sky')} />
        <circle cx="610" cy="120" r="130" fill={u('sun')} /><circle cx="610" cy="120" r="42" fill="#fff6dc" />
        <Cloud x={190} y={84} s={1.2} o={0.75} /><Cloud x={420} y={58} s={0.8} o={0.6} /><Cloud x={740} y={64} s={0.9} o={0.5} />
        <rect y="232" width="800" height="90" fill={u('sea')} />
        <path d="M568 240h84M582 250h58M560 262h70M596 274h44" stroke="#fff4cf" strokeWidth="3" strokeLinecap="round" opacity=".8" />
        <path d="M0 214Q60 160 130 172 190 150 246 196 300 208 352 236L380 244H0Z" fill="#6fa088" />
        <path d="M0 236Q90 196 170 222T350 246H0Z" fill="#4f8673" />
        <path d="M800 200Q750 176 716 206 684 218 664 236L650 244H800Z" fill="#6fa088" />
        <path d="M0 292Q200 272 420 286T800 280V500H0Z" fill="#e5c48b" />
        <path d="M0 306Q200 290 420 300T800 296V500H0Z" fill="#7ea46c" />
        <path d="M0 340H800V436H0Z" fill="#4d5560" /><path d="M0 336H800V344H0Z" fill="#e8e2d2" />
        <path d="M0 396H800" stroke="#f3d27b" strokeWidth="5" strokeDasharray="46 34" />
        <rect y="436" width="800" height="64" fill="#5d8658" />
        {[40, 118, 196, 700, 778].map((x) => <g key={x}><rect x={x - 3} y="304" width="6" height="34" fill="#efe7d8" /></g>)}
        <path d="M0 312H226M670 312H800" stroke="#efe7d8" strokeWidth="6" />
        <ellipse cx="430" cy="372" rx="196" ry="11" fill="#20262e" opacity=".45" />
        <path d="M250 352Q236 350 238 322 240 286 276 276L322 266Q360 206 420 200 492 192 540 226L584 266Q618 272 624 300 630 340 618 352Z" fill={u('body')} />
        <path d="M338 266Q370 220 422 215H436V268Z" fill={u('glass')} /><path d="M450 215Q496 212 526 236L558 266 450 268Z" fill={u('glass')} />
        <path d="M388 220 356 267H370L404 217ZM478 215 462 268H470L488 216Z" fill="#fff" opacity=".4" />
        <path d="M242 306Q430 290 624 302L622 316Q430 304 240 322Z" fill="#fff" opacity=".16" />
        <path d="M443 214V346M332 268Q326 310 340 346M562 268Q576 300 566 330" stroke="#8e2e29" strokeWidth="2.500" fill="none" opacity=".7" />
        <path d="M244 336H622Q622 350 616 353H252Q244 348 244 336Z" fill="#3b3138" />
        <rect x="396" y="284" width="26" height="5" rx="2.500" fill="#8e2e29" /><rect x="516" y="284" width="26" height="5" rx="2.500" fill="#8e2e29" />
        <path d="M240 304Q244 288 270 286L266 304Q252 310 240 308Z" fill="#fff6d6" /><path d="M624 296Q610 284 600 288L606 304H625Z" fill="#7d1f22" />
        {[308, 556].map((x) => (
          <g key={x}>
            <circle cx={x} cy="346" r="38" fill="#3b3138" /><circle cx={x} cy="348" r="31" fill="#20242b" /><circle cx={x} cy="348" r="20" fill="#d9dee0" />
            {[0, 72, 144, 216, 288].map((a) => <rect key={a} x={x - 3} y="330" width="6" height="16" fill="#5a636c" transform={`rotate(${a} ${x} 348)`} />)}
            <circle cx={x} cy="348" r="5" fill="#5a636c" />
          </g>
        ))}
      </>
    ),
  },
  laptop: {
    focus: [424, 190, 340],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('wall')} x2={1} stops={[[0, '#274b57'], [1, '#1b3344']]} />
          <Grad id={id('screen')} x2={1} stops={[[0, '#ffb27a'], [0.45, '#e5708a'], [1, '#6557b8']]} />
          <Grad id={id('desk')} stops={[[0, '#c78a5b'], [1, '#87543a']]} />
          <Grad id={id('cone')} stops={[[0, '#ffe2a0', 0.7], [1, '#ffe2a0', 0]]} />
          <Glow id={id('lamp')} color="#ffd98f" a={0.5} />
          <Glow id={id('halo')} color="#f08d8d" a={0.4} />
        </defs>
        <Sky fill={u('wall')} />
        <circle cx="182" cy="190" r="250" fill={u('lamp')} /><ellipse cx="430" cy="210" rx="280" ry="200" fill={u('halo')} />
        <rect x="596" y="126" width="204" height="9" fill="#a86d48" /><rect x="596" y="135" width="204" height="5" fill="#7c4c36" />
        {[[616, 62, 18, '#e2a04f'], [636, 74, 14, '#c95f56'], [652, 56, 20, '#4f9a8c'], [674, 70, 13, '#ead9b8'], [689, 64, 17, '#6c74b5']].map(([x, y, w, c]) => (
          <g key={x}><rect x={x} y={y} width={w} height={126 - Number(y)} rx="1.500" fill={c as string} /><rect x={x} y={Number(y) + 9} width={w} height="4" fill="#fff" opacity=".4" /></g>
        ))}
        <path d="M728 126h40l-5-28h-30Z" fill="#e8dcc8" /><path d="M748 100q-26-14-20-42 20 10 20 42 0-34 24-46 4 30-24 46" fill="#58a07c" />
        <rect y="352" width="800" height="148" fill={u('desk')} /><rect y="352" width="800" height="7" fill="#e3ac79" />
        <path d="M112 132 236 132 316 352H40Z" fill={u('cone')} />
        <path d="M112 134Q116 88 156 84H192Q232 88 236 134Z" fill="#e9b04c" /><path d="M176 84H192Q232 88 236 134H190Z" fill="#c98a35" />
        <path d="M171 134h7v204h-7z" fill="#dfd3c0" /><path d="M134 352q2-15 40-15t40 15Z" fill="#dfd3c0" />
        <path d="M262 126q0-14 14-14H576q14 0 14 14V336H262Z" fill="#171c26" />
        <rect x="273" y="123" width="306" height="204" rx="5" fill={u('screen')} />
        <circle cx="486" cy="196" r="34" fill="#ffe6b5" />
        <path d="M273 262Q330 214 392 248T500 236 579 254V322q0 5-5 5H278q-5 0-5-5Z" fill="#8d4e96" opacity=".8" />
        <path d="M273 290Q352 250 430 284T579 278V322q0 5-5 5H278q-5 0-5-5Z" fill="#43327c" />
        <path d="M273 123H400L300 327H273Z" fill="#fff" opacity=".08" /><circle cx="426" cy="117.500" r="2" fill="#5c6675" />
        <path d="M262 336H590L638 368H214Z" fill="#cdd3da" /><path d="M280 341H572L592 356H260Z" fill="#59616e" /><path d="M378 358H474L480 367H372Z" fill="#aab2bc" />
        <path d="M214 368H638V372Q634 378 624 378H228Q218 378 214 372Z" fill="#8f98a5" />
        <ellipse cx="426" cy="381" rx="222" ry="6" fill="#3b221a" opacity=".35" />
        <path d="M664 312h52v44q0 14-14 14h-24q-14 0-14-14Z" fill="#f0e7da" /><path d="M694 312h22v44q0 14-14 14h-8Z" fill="#cfc0b0" /><path d="M716 322h8q13 0 13 13t-13 13h-8" fill="none" stroke="#cfc0b0" strokeWidth="6" />
        <path d="M680 300q-7-11 0-20t0-20M700 300q-7-11 0-20t0-20" stroke="#fff" strokeWidth="3.500" fill="none" opacity=".35" strokeLinecap="round" />
      </>
    ),
  },
  home: {
    focus: [410, 200, 350],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('sky')} stops={[[0, '#34507e'], [0.36, '#8a83a8'], [0.6, '#f3b697'], [0.72, '#fcdcae']]} />
          <Grad id={id('wall')} x2={1} y2={0} stops={[[0, '#fbf0df'], [1, '#e8d3bd']]} />
          <Grad id={id('lawn')} stops={[[0, '#6c9a68'], [1, '#335a4a']]} />
          <Glow id={id('win')} color="#ffd685" a={0.55} />
        </defs>
        <Sky fill={u('sky')} />
        {scatter(17, 24, (r, i) => <circle key={i} cx={r() * 800} cy={r() * 110} r={0.8 + r()} fill="#fff" opacity={0.3 + r() * 0.5} />)}
        <Cloud x={150} y={130} s={1.2} fill="#f3c3b4" o={0.6} /><Cloud x={690} y={96} s={1} fill="#dba9b2" o={0.55} />
        <path d="M0 300Q130 236 270 282T560 268 800 290V400H0Z" fill="#7d86a0" /><path d="M0 330Q170 280 340 316T800 312V420H0Z" fill="#567a78" />
        <path d="M0 356Q200 326 420 342T800 344V500H0Z" fill={u('lawn')} />
        <rect x="158" y="262" width="13" height="92" fill="#4f3a39" /><circle cx="164" cy="222" r="56" fill="#3f7564" /><circle cx="130" cy="252" r="38" fill="#356756" /><circle cx="200" cy="250" r="40" fill="#2f5d50" /><circle cx="150" cy="206" r="28" fill="#5a917a" opacity=".7" />
        <Pine x={690} y={354} h={150} fill="#2f6455" shade="#265448" /><Pine x={742} y={362} h={112} fill="#3c7664" shade="#2f6455" />
        <rect x="506" y="112" width="30" height="66" fill="#a4574b" /><rect x="501" y="106" width="40" height="10" fill="#7f3f3c" />
        <path d="M524 98q-10-14 4-24t2-26q22 14 8 30t2 20Z" fill="#fff" opacity=".35" />
        <rect x="266" y="214" width="302" height="140" fill={u('wall')} />
        <path d="M246 220 300 132H536L590 220Z" fill="#4a5478" /><path d="M456 132H536L590 220H500Z" fill="#3b4465" />
        <path d="M288 354V200L364 132 440 200V354Z" fill="#fdf5e7" /><path d="M270 212 364 122 458 212 446 224 364 146 282 224Z" fill="#39415f" />
        <circle cx="364" cy="184" r="15" fill="#ffd685" stroke="#fff" strokeWidth="5" /><path d="M364 170v28M350 184h28" stroke="#fff" strokeWidth="3" />
        <ellipse cx="326" cy="258" rx="62" ry="58" fill={u('win')} /><ellipse cx="516" cy="270" rx="80" ry="62" fill={u('win')} />
        {[[306, 232, 40, 52], [474, 240, 34, 52], [518, 240, 34, 52]].map(([x, y, w, h]) => (
          <g key={x}><rect x={x - 5} y={y - 5} width={w + 10} height={h + 10} fill="#fff" /><rect x={x} y={y} width={w} height={h} fill="#ffd685" /><path d={`M${x + w / 2} ${y}v${h}M${x} ${y + h / 2}h${w}`} stroke="#fff" strokeWidth="3.500" /><rect x={x - 8} y={y + h + 4} width={w + 16} height="6" fill="#c9a98c" /></g>
        ))}
        <path d="M376 354V260q0-4 4-4h42q4 0 4 4v94Z" fill="#c4554a" /><path d="M383 266h36v32h-36z" fill="#ffd685" /><circle cx="418" cy="314" r="3.500" fill="#f5cf7c" />
        <rect x="366" y="350" width="70" height="8" fill="#cbb8a4" /><path d="M376 358H426Q438 410 520 500H330Q384 420 376 358Z" fill="#dcc6a8" />
        {[284, 306, 330, 462, 488, 514, 540, 562].map((x, i) => <circle key={x} cx={x} cy={352 - (i % 2) * 4} r={15} fill={i % 2 ? '#4d8168' : '#3b6d59'} />)}
        {scatter(3, 18, (r, i) => { const x = i < 9 ? 276 + r() * 64 : 456 + r() * 112; return <circle key={i} cx={x} cy={344 + r() * 14} r="3" fill={['#f6c1c6', '#fff', '#f5cf7c'][i % 3]} /> })}
        {[...Array(9).keys(), ...Array(9).keys()].map((k, i) => { const x = i < 9 ? 8 + k * 30 : 548 + k * 30; return <path key={i} d={`M${x} 412v-36l7-8 7 8v36Z`} fill="#f7efe2" /> })}
        <path d="M0 384H262M548 384H800M0 400H262M548 400H800" stroke="#e5d8c6" strokeWidth="5" />
      </>
    ),
  },
  beach: {
    focus: [470, 210, 350],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('sky')} stops={[[0, '#3f9fc9'], [0.35, '#93d2dc'], [0.52, '#fdeecb']]} />
          <Grad id={id('sea')} stops={[[0, '#2787a8'], [0.5, '#35b0b6'], [1, '#9ce0d2']]} />
          <Grad id={id('sand')} stops={[[0, '#fbe6bd'], [1, '#d9a86f']]} />
          <Glow id={id('sun')} color="#fffbe6" />
        </defs>
        <Sky fill={u('sky')} />
        <circle cx="330" cy="104" r="140" fill={u('sun')} /><circle cx="330" cy="104" r="40" fill="#fffbea" />
        <Cloud x={150} y={150} s={1.2} o={0.85} /><Cloud x={520} y={70} s={0.9} o={0.75} /><Cloud x={420} y={196} s={0.7} o={0.6} />
        <path d="M60 228Q110 184 160 200 206 182 250 228Z" fill="#5b9c93" /><path d="M150 228Q180 206 214 212 236 212 250 228Z" fill="#438378" />
        <rect y="226" width="800" height="150" fill={u('sea')} />
        <path d="M296 236h70M306 246h50M290 258h76M314 270h36" stroke="#fffbe0" strokeWidth="3" strokeLinecap="round" opacity=".75" />
        <g transform="translate(78 0)">
          <path d="M468 246h60l-10 13h-40Z" fill="#b84b42" /><path d="M496 244V178L530 236Z" fill="#fff" /><path d="M491 244V190L466 236Z" fill="#fbdcae" />
        </g>
        <path d="M0 330Q160 300 330 326T620 318 800 330V350Q640 334 520 344T260 346 0 350Z" fill="#fff" opacity=".8" />
        <path d="M0 344Q160 316 330 340T620 332 800 342V500H0Z" fill={u('sand')} />
        <path d="M0 420Q240 388 470 412T800 400V500H0Z" fill="#c48e5c" opacity=".35" />
        {scatter(19, 34, (r, i) => <circle key={i} cx={r() * 800} cy={360 + r() * 130} r="1.600" fill="#b98350" opacity=".6" />)}
        <Palm x={682} y={372} h={236} lean={-46} /><Palm x={742} y={384} h={176} lean={30} />
        <ellipse cx="700" cy="378" rx="80" ry="12" fill="#b98350" opacity=".4" /><path d="M650 380q8-26 18-4 8-32 18 0 12-26 18 0 14-22 20 2Z" fill="#2a8a6a" />
        <ellipse cx="424" cy="386" rx="132" ry="10" fill="#a9733f" opacity=".4" />
        <path d="M430 384 402 214" stroke="#fff7e6" strokeWidth="6" strokeLinecap="round" />
        <g transform="translate(404 226) rotate(-9)">
          <path d="M-106 18Q-92-62 0-66 92-62 106 18 88 6 70 18 52 6 35 18 17 6 0 18-17 6-35 18-52 6-70 18-88 6-106 18Z" fill="#fff4de" />
          <path d="M-70 18Q-60-46 0-66-24-40-35 18-52 6-70 18ZM70 18Q60-46 0-66 24-40 35 18 52 6 70 18ZM-106 18Q-92-62 0-66-76-46-88 9-98 11-106 18ZM106 18Q92-62 0-66 76-46 88 9 98 11 106 18Z" fill="#e8604c" />
          <circle cy="-68" r="5" fill="#c9463a" />
        </g>
        <path d="M330 352 442 352 496 312" stroke="#7a4d33" strokeWidth="7" fill="none" strokeLinecap="round" strokeLinejoin="round" /><path d="M352 354 340 384M438 354 456 384" stroke="#7a4d33" strokeWidth="6" strokeLinecap="round" />
        <path d="M330 346 440 346 492 306" stroke="#2f7f94" strokeWidth="9" fill="none" strokeLinecap="round" strokeLinejoin="round" />
        <circle cx="544" cy="376" r="15" fill="#fff" /><path d="M544 361a15 15 0 0 1 13 7.500L544 376ZM557 383.500A15 15 0 0 1 544 391V376ZM531 383.500a15 15 0 0 1 0-15L544 376Z" fill="#f0b03f" />
      </>
    ),
  },
  graduation: {
    focus: [418, 160, 330],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('sky')} stops={[[0, '#6fa3d8'], [0.4, '#b9d6e8'], [0.66, '#fdeccb']]} />
          <Grad id={id('stone')} x2={1} y2={0} stops={[[0, '#f7ead6'], [1, '#dcc6ae']]} />
          <Glow id={id('sun')} color="#fff6da" />
        </defs>
        <Sky fill={u('sky')} />
        <circle cx="416" cy="190" r="240" fill={u('sun')} />
        <Cloud x={120} y={110} s={1.3} o={0.8} /><Cloud x={700} y={150} s={1.2} o={0.75} /><Cloud x={590} y={50} s={0.7} o={0.6} />
        {scatter(29, 13, (r, i) => <circle key={i} cx={i * 68} cy={336 + r() * 16} r={36 + r() * 20} fill={i % 2 ? '#6f9e83' : '#5d8f78'} />)}
        <rect x="150" y="276" width="532" height="104" fill="#d29a7c" /><rect x="150" y="268" width="532" height="10" fill="#efe0ca" />
        {[172, 214, 256, 556, 598, 640].map((x) => <path key={x} d={`M${x} 350v-40a11 11 0 0 1 22 0v40Z`} fill="#54687f" stroke="#efe0ca" strokeWidth="4" />)}
        <path d="M382 212h72v-24q0-26-36-34-36 8-36 34Z" fill="#6f98a0" /><path d="M418 154q36 8 36 34v24h-24q4-40-12-58Z" fill="#557f8a" /><rect x="374" y="208" width="88" height="10" fill="#efe0ca" /><path d="M416 132h4v24h-4z" fill="#d7a648" />
        <path d="M292 266 418 214 544 266Z" fill={u('stone')} /><path d="M326 260 418 223 510 260Z" fill="#cdb298" /><circle cx="418" cy="246" r="9" fill="#f7ead6" />
        <rect x="292" y="264" width="252" height="12" fill="#f7ead6" /><rect x="304" y="276" width="228" height="100" fill="#7b6a6a" />
        {[308, 350, 392, 428, 470, 512].map((x) => <g key={x}><rect x={x} y="276" width="17" height="98" fill={u('stone')} /><rect x={x - 3} y="274" width="23" height="6" fill="#f7ead6" /></g>)}
        <path d="M296 372H540L548 382H288ZM282 382H554L564 394H272Z" fill="#efe0ca" /><path d="M288 380H548V384H288Z" fill="#c9b39a" />
        <path d="M0 384Q200 368 280 392H556Q640 368 800 384V500H0Z" fill="#6a9a6c" /><path d="M280 394H556L650 500H190Z" fill="#e2cba8" />
        {scatter(61, 46, (r, i) => {
          const [x, y] = [90 + r() * 640, 16 + r() * 250]
          return <rect key={i} x={x} y={y} width={5 + r() * 4} height={9 + r() * 5} rx="1.500" fill={['#e8604c', '#f0b94d', '#3f8f86', '#fff', '#6c74b5'][i % 5]} transform={`rotate(${r() * 180} ${x} ${y})`} />
        })}
        <Cap x={214} y={150} s={0.62} r={-24} c="#33507e" d="#253c62" /><Cap x={610} y={128} s={0.7} r={22} c="#33507e" d="#253c62" /><Cap x={708} y={226} s={0.42} r={-14} c="#4a6795" d="#365078" /><Cap x={110} y={236} s={0.4} r={18} c="#4a6795" d="#365078" />
        <Cap x={412} y={98} s={1.3} r={-9} />
      </>
    ),
  },
  mountain: {
    focus: [430, 210, 350],
    draw: (u, id) => (
      <>
        <defs>
          <Grad id={id('sky')} stops={[[0, '#2d5f8c'], [0.35, '#7fb0c4'], [0.6, '#fbdcae']]} />
          <Grad id={id('peak')} stops={[[0, '#6d86a5'], [1, '#48637f']]} />
          <Grad id={id('lake')} stops={[[0, '#f0c9a0'], [0.25, '#7fb0bb'], [1, '#2a5a70']]} />
          <Glow id={id('sun')} color="#fff0c4" /><Glow id={id('fire')} color="#ffbd66" a={0.7} />
        </defs>
        <Sky fill={u('sky')} />
        <circle cx="560" cy="172" r="150" fill={u('sun')} /><circle cx="560" cy="172" r="38" fill="#fff4d6" />
        <Cloud x={170} y={92} s={1.1} o={0.6} /><Cloud x={690} y={84} s={0.9} o={0.5} />
        <path d="M0 316 90 214 150 258 236 164 330 262 420 220 540 306 640 208 730 270 800 222V340H0Z" fill="#9fb6c6" />
        <path d="M150 336 372 86 470 196 506 172 660 336Z" fill={u('peak')} />
        <path d="M372 86 470 196 506 172 660 336H440L402 250 418 196Z" fill="#2f4a68" opacity=".55" />
        <path d="M372 86 432 153 420 178 404 160 398 196 378 170 360 206 346 176 318 196 300 167Z" fill="#fdfaf4" /><path d="M372 86 432 153 420 178 404 160 398 196 388 182Z" fill="#cbd8e6" />
        <path d="M506 172 548 217 530 212 520 232 506 206 494 214 484 187Z" fill="#fdfaf4" />
        <path d="M0 326Q120 280 260 316T560 312 800 300V360H0Z" fill="#4c7a74" />
        {scatter(13, 30, (r, i) => <Pine key={i} x={i * 28 + r() * 10} y={342} h={38 + r() * 34} fill="#2f6058" />)}
        <rect y="340" width="800" height="160" fill={u('lake')} />
        <path d="M196 342H624L480 420 440 398 372 456Z" fill="#355a72" opacity=".4" />
        {scatter(37, 22, (r, i) => { const [x, y] = [r() * 760, 350 + r() * 70]; return <path key={i} d={`M${x} ${y}h${20 + r() * 50}`} stroke="#fff" strokeWidth="2" opacity=".3" strokeLinecap="round" /> })}
        <path d="M0 384Q90 352 190 372 300 366 390 398 520 420 640 384 730 356 800 366V500H0Z" fill="#2c5148" /><path d="M0 430Q240 396 460 430T800 412V500H0Z" fill="#1d3a37" />
        <Pine x={70} y={398} h={210} fill="#23544a" shade="#1a443d" /><Pine x={136} y={404} h={150} fill="#2d6557" shade="#23544a" /><Pine x={20} y={410} h={160} fill="#2d6557" shade="#23544a" />
        <Pine x={724} y={400} h={220} fill="#23544a" shade="#1a443d" /><Pine x={776} y={408} h={160} fill="#2d6557" shade="#23544a" />
        <ellipse cx="300" cy="386" rx="130" ry="50" fill={u('fire')} />
        <path d="M206 392 280 304 366 392Z" fill="#e8793f" /><path d="M280 304 366 392H304Z" fill="#bf5430" /><path d="M280 304 304 392H256Z" fill="#ffdc92" /><path d="M280 304 284 392H256Z" fill="#fff0c2" /><path d="M276 296 280 306 285 296" stroke="#7a4d33" strokeWidth="4" fill="none" />
        <path d="M402 396h38M406 402l30-9" stroke="#5d3d2c" strokeWidth="7" strokeLinecap="round" /><path d="M421 394q-19-11-6-28 2 8 6 9-2-15 9-23-1 13 7 20 7 13-6 22Z" fill="#f59a3d" /><path d="M422 394q-8-7 0-17 8 10 4 17Z" fill="#ffe08a" />
      </>
    ),
  },
}

/** Crops the 800×500 artwork around its subject for any aspect ratio, keeping the subject above the text area. */
function cropFor([fx, fy, side]: Art['focus'], w: number, h: number, thumb: boolean) {
  const a = w / h || 1.6
  let vw = a > 1.6 ? 800 : 500 * a
  if (thumb) vw = Math.min(vw, side * Math.max(1, a))
  const vh = vw / a
  return [clamp(fx - vw / 2, 0, 800 - vw), clamp(fy - vh * (thumb ? 0.5 : 0.44), 0, 500 - vh), vw, vh].map((n) => n.toFixed(1)).join(' ')
}

export function GoalScene({ scene, scrim, title, className }: GoalSceneProps) {
  const [ref, { width, height }] = useSize<HTMLDivElement>()
  const uid = useSvgId()
  const art = ART[scene] ?? ART.mountain
  const thumb = width > 0 && Math.min(width, height) < 110
  const id = (n: string) => `${uid}-${n}`
  return (
    <div ref={ref} className={cx('lc-scene', (scrim ?? !thumb) && 'lc-scrim', className)} role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <svg viewBox={cropFor(art.focus, width, height, thumb)} preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        {art.draw((n) => `url(#${id(n)})`, id)}
      </svg>
    </div>
  )
}
