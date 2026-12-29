import './globals.css';

const card = {
  maxWidth: 760, margin: '48px auto', padding: '2rem',
  border: '1px solid rgba(255,255,255,.10)', borderRadius: 26,
  background: 'linear-gradient(160deg,rgba(255,122,24,.09),rgba(18,20,30,.72) 42%,rgba(34,211,238,.06))',
  backdropFilter: 'blur(20px) saturate(155%)', WebkitBackdropFilter: 'blur(20px) saturate(155%)',
  boxShadow: '0 30px 70px rgba(0,0,0,.5), inset 0 1px 0 rgba(255,255,255,.12)',
};
export const h2 = { margin: '1.6rem 0 .4rem', fontSize: '1.1rem', color: '#ffb347' };
export const p = { color: '#a7a9b8', lineHeight: 1.7 };
export const link = { color: '#ffb347' };

export function LegalShell({ title, children }) {
  return (
    <main>
      <div className="bgfx"><div className="orb o1" /><div className="orb o2" /><div className="gridfx" /></div>
      <section style={card}>
        <div className="brand">
          <img src="/favicon.jpg?v=mascot2" alt="" />
          <span>FOXY <b>VIDEEO</b></span>
        </div>
        <h1 style={{ fontSize: 'clamp(34px,6vw,52px)', margin: '1.2rem 0 .4rem' }}>{title}</h1>
        {children}
        <div style={{ marginTop: '2rem', paddingTop: '1rem', borderTop: '1px solid rgba(255,255,255,.10)', fontSize: 14 }}>
          <a href="/" style={link}>Home</a> · <a href="/privacy" style={link}>Privacy</a> ·{' '}
          <a href="/terms" style={link}>Terms</a> · <a href="/contact" style={link}>Contact</a>
        </div>
      </section>
      <footer>
        <img src="/favicon.jpg?v=mascot2" alt="" /> FOXY TECH · videeo — lyrics, typed as JavaScript
      </footer>
    </main>
  );
}
