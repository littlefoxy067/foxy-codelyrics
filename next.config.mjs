/** @type {import('next').NextConfig} */
const native = ['./node_modules/ffmpeg-static/**', './node_modules/sharp/**', './node_modules/@img/**', './node_modules/@napi-rs/**'];
export default {
  serverExternalPackages: ['sharp', 'ffmpeg-static', '@napi-rs/canvas', 'yt-search', 'cheerio'],
  outputFileTracingIncludes: {
    '/api/prepare': native,
    '/api/chunk': native,
    '/api/stitch': native,
    '/api/generate': native,
  },
};
