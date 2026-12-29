import { LegalShell, p, link } from '../legal-shared.js';

export const metadata = {
  title: 'Contact — FOXY CodeLyrics',
  description: 'Contact FOXY TECH about Videeo.',
  alternates: { canonical: '/contact' },
};

export default function Contact() {
  return (
    <LegalShell title="Contact">
      <p style={p}>
        Found a bug, a song that won&rsquo;t sync, or just want to say hi? Reach FOXY TECH here:
      </p>
      <ul style={p}>
        <li>
          Instagram:{' '}
          <a href="https://instagram.com/little_foxy067" target="_blank" rel="noopener" style={link}>
            @little_foxy067
          </a>
        </li>
        <li>
          GitHub:{' '}
          <a href="https://github.com/littlefoxy067" target="_blank" rel="noopener" style={link}>
            github.com/littlefoxy067
          </a>
        </li>
      </ul>
      <p style={p}>
        For bug reports, include the song name and what happened — it makes fixing much faster.
      </p>
    </LegalShell>
  );
}
