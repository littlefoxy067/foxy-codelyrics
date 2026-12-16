/** @type {import('next').NextConfig} */
export default {
  serverExternalPackages: ['sharp', 'ffmpeg-static'],
  outputFileTracingIncludes: { '/api/**/*': ['./node_modules/ffmpeg-static/**', './node_modules/sharp/**', './node_modules/@img/**'] },
};
