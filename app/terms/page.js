import { LegalShell, h2, p, link } from '../legal-shared.js';

export const metadata = {
  title: 'Terms — FOXY CodeLyrics',
  description: 'Terms for using Videeo to make lyric videos typed as JavaScript.',
  alternates: { canonical: '/terms' },
};

export default function Terms() {
  return (
    <LegalShell title="Terms">
      <p style={p}>Last updated 29 December 2026</p>
      <p style={p}>By using Videeo you agree to these terms.</p>
      <h2 style={h2}>Use of the site</h2>
      <p style={p}>
        Use the site for personal, lawful purposes only. Songs and lyrics belong to their
        respective owners; this site does not claim ownership of them, and you are
        responsible for having the right to use and share videos you generate. Do not
        abuse, overload, or try to break the site or the services behind it.
      </p>
      <h2 style={h2}>Availability</h2>
      <p style={p}>
        The site is provided free, &ldquo;as is&rdquo;, without warranties. Generation depends on
        third-party services and available synced lyrics, and features may change, break
        or be removed at any time. If no synced lyrics exist for a song, a video cannot
        be made for it.
      </p>
      <h2 style={h2}>Liability</h2>
      <p style={p}>
        FOXY TECH is not liable for losses arising from use of the site or from videos
        generated through it.
      </p>
      <h2 style={h2}>Contact</h2>
      <p style={p}>Questions? See the <a href="/contact" style={link}>contact page</a>.</p>
    </LegalShell>
  );
}
