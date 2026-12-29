import { LegalShell, h2, p, link } from '../legal-shared.js';

export const metadata = {
  title: 'Privacy — FOXY CodeLyrics',
  description: 'How Videeo handles your song searches, uploads and generated lyric videos.',
  alternates: { canonical: '/privacy' },
};

export default function Privacy() {
  return (
    <LegalShell title="Privacy">
      <p style={p}>Last updated 29 December 2026</p>
      <p style={p}>
        Videeo (FOXY CodeLyrics) is a free tool by FOXY TECH that turns a song into a
        lyric video typed as JavaScript — a clip of the most-loved part, or the full song.
      </p>
      <h2 style={h2}>What we collect</h2>
      <p style={p}>
        We do not ask you to create an account, and we do not sell personal data. When you
        search for a song, paste an audio link, or upload an audio file, that request is
        sent to our server only so the video can be generated and returned to you.
      </p>
      <h2 style={h2}>Your uploads and videos</h2>
      <p style={p}>
        Uploaded audio and generated videos are processed to fulfil your request and are
        not published by us. Downloads are saved by your own browser, on your device.
      </p>
      <h2 style={h2}>Third-party services</h2>
      <p style={p}>
        Song search, audio and synced lyrics rely on outside providers (for example
        YouTube and lyrics databases). Those providers receive the queries needed to
        answer your request and handle them under their own privacy policies.
      </p>
      <h2 style={h2}>Contact</h2>
      <p style={p}>Questions about privacy? Reach us through the <a href="/contact" style={link}>contact page</a>.</p>
    </LegalShell>
  );
}
