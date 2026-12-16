/** @type {import('next').NextConfig} */
const native = ['./node_modules/ffmpeg-static/**', './node_modules/sharp/**', './node_modules/@img/**'];
export default {
  serverExternalPackages: ['sharp', 'ffmpeg-static'],
  outputFileTracingIncludes: {
    '/api/prepare': native,
    '/api/chunk': native,
    '/api/stitch': native,
    '/api/generate': native,
  },
};
