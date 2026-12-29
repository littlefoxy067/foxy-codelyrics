import { LegalShell, p } from './legal-shared.js';

export const metadata = {
  title: '404 — FOXY CodeLyrics',
  description: 'This page does not exist on Videeo.',
  robots: { index: false, follow: false },
};

export default function NotFound() {
  return (
    <LegalShell title="This line isn't in the song 🦊">
      <div
        style={{
          fontSize: '4.5rem', fontWeight: 900, lineHeight: 1,
          background: 'linear-gradient(92deg,#ff7a18,#ffb347 55%,#22d3ee)',
          WebkitBackgroundClip: 'text', backgroundClip: 'text', color: 'transparent',
          fontFamily: 'ui-monospace,Menlo,Consolas,monospace',
        }}
      >
        404
      </div>
      <p style={p}>
        <code style={{ color: '#addb67' }}>// page not found — no synced lyrics for this URL</code>
      </p>
      <p style={p}>The page you&rsquo;re looking for wandered off. Head back and pick a song instead.</p>
      <a
        href="/"
        style={{
          display: 'inline-block', marginTop: '1.2rem', padding: '.85rem 1.6rem',
          borderRadius: 999, fontWeight: 800, color: '#1a0e00',
          background: 'linear-gradient(92deg,#ff7a18,#ffb347)', textDecoration: 'none',
        }}
      >
        Back to Videeo
      </a>
    </LegalShell>
  );
}
