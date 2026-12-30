import { CHUNK_SECONDS } from '@/lib/server.js';
export const runtime='nodejs';
export async function GET(){return Response.json({ok:true,service:'foxy-codelyrics',chunkSeconds:CHUNK_SECONDS,modes:['clip','full']});}
