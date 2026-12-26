import { ICONS, PI_ICON } from "../App.jsx";
import { COLOR, DARK, FONT, TINTS, TINTS_DARK } from "../theme.js";

// ── Brand sprout mark (matches the app logo + VeBetterDAO listing assets) ──
export function SproutIcon({ size = 20, color = COLOR.white }) {
  return (
    <svg viewBox="0 0 512 512" width={size} height={size} aria-hidden="true" style={{ display:"block" }}>
      <path d="M256 380 C 247 330 250 300 256 256" fill="none" stroke={color} strokeWidth="20" strokeLinecap="round"/>
      <path d="M256 268 C 238 244 238 212 256 184 C 274 212 274 244 256 268 Z" fill={color}/>
      <path d="M254 300 C 300 314 358 288 382 232 C 322 218 268 250 254 300 Z" fill={color}/>
      <path d="M258 300 C 212 314 154 288 130 232 C 190 218 244 250 258 300 Z" fill={color}/>
    </svg>
  );
}

// Rounded green-gradient tile containing the sprout — the app's logo lockup.
export function LogoTile({ size = 30, shadow = true }) {
  return (
    <div style={{
      width:size, height:size, borderRadius:Math.round(size*0.23),
      background:`linear-gradient(135deg,${COLOR.logoFrom},${COLOR.logoMid} 55%,${COLOR.logoTo})`,
      display:"flex", alignItems:"center", justifyContent:"center", flexShrink:0,
      boxShadow: shadow ? "0 6px 18px rgba(0,0,0,0.28)" : "none",
    }}>
      <SproutIcon size={Math.round(size*0.62)} />
    </div>
  );
}

export function PiItem({ icon, n, title, sub, row = false }) {
  return (
    <li className={row ? "pi-li pi-row" : "pi-li"}>
      {n ? <span className="pi-num" aria-hidden="true">{n}</span> : <span className="pi-ic" aria-hidden="true"><svg viewBox="0 0 24 24">{PI_ICON[icon]}</svg></span>}
      <div><b>{title}</b>{sub && <span>{sub}</span>}</div>
    </li>
  );
}

export function Icon({ name, size = 18, color = "currentColor", sw = 1.8 }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={sw} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" style={{ display: "block", flexShrink: 0 }}>
      {ICONS[name]}
    </svg>
  );
}

export function IconTile({ name, tint = "green", T, size = 32, round = false }) {
  const dark = T === DARK;
  const fg = dark ? TINTS_DARK[tint][0] : TINTS[tint][0];
  const bg = dark ? `${fg}26` : TINTS[tint][1];
  return (
    <span aria-hidden="true" data-icon={name} style={{ width: size, height: size, flexShrink: 0, borderRadius: round ? "50%" : 8, background: bg, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <Icon name={name} size={Math.round(size * 0.53)} color={fg} />
    </span>
  );
}

// The arrow of something that opens: down, and up once it is open.
export function Chevron({ open = false, size = 16, color = "currentColor" }) {
  return <span aria-hidden="true" style={{ display: "flex", flexShrink: 0, transform: open ? "rotate(180deg)" : "none" }}><Icon name="chev" size={size} color={color} sw={2} /></span>;
}

// A screen on the way into the app (connecting, access, the impact page): the intro's
// look, the same on a phone and a computer, in light and dark. `foot` stays in view
// (the button is never pushed off a short screen); with `footInside` it scrolls along.
export function Entry({ dlg, z, help, onHelp, foot, footInside = false, children, ...rest }) {
  const footer = foot && <div className="pi-foot">{foot}</div>;
  return (
    <div {...dlg} {...rest} className="entry pi" style={z ? { zIndex: z } : undefined}>
      <div className="pi-top">
        <LogoTile size={28} shadow={false} /><span>Green Utility Log</span>
        {onHelp && <button type="button" className="pi-skip pi-help" data-entry-help aria-label={help} title={help} onClick={onHelp}><Icon name="help" size={22} /></button>}
      </div>
      <div className="ob-scroll"><div className="pi-body">{children}</div>{footInside && footer}</div>
      {!footInside && footer}
    </div>
  );
}

export function RowButton({ icon, tint = "green", label, sub, right, danger, onClick, T, last, open }) {
  return (
    <button type="button" onClick={onClick} aria-expanded={open}
      style={{display:"flex",alignItems:"center",gap:12,width:"100%",minHeight:56,padding:"8px 14px",border:"none",borderBottom:last?"none":`1px solid ${T.border}`,background:"transparent",textAlign:"left",cursor:"pointer",color:T.text,font:"inherit"}}>
      {ICONS[icon] ? <IconTile name={icon} tint={danger ? "orange" : tint} T={T} /> : <span aria-hidden="true" style={{width:32,height:32,flexShrink:0,borderRadius:6,background:T.bgAlt,display:"flex",alignItems:"center",justifyContent:"center",fontSize:FONT.md}}>{icon}</span>}
      <span style={{flex:1,minWidth:0,display:"flex",flexDirection:"column",gap:1}}>
        <span style={{fontSize:FONT.sm,fontWeight:700,color:danger?T.gas:T.text}}>{label}</span>
        {sub && <span style={{fontSize:FONT.xs,color:T.textSoft,lineHeight:1.35}}>{sub}</span>}
      </span>
      {right ?? (open === undefined ? <span aria-hidden="true" style={{color:T.textSoft,fontSize:FONT.lg}}>›</span> : <Chevron open={open} color={T.textSoft} />)}
    </button>
  );
}
