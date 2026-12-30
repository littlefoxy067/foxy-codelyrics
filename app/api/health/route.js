import { CHUNK_SECONDS, RENDER_CONCURRENCY } from '@/lib/server.js';
import { BIG_RENDER } from '@/lib/codeLyrics.js';
export const runtime='nodejs';
export async function GET(){return Response.json({ok:true,service:'foxy-codelyrics',chunkSeconds:CHUNK_SECONDS,renderConcurrency:RENDER_CONCURRENCY,profile:BIG_RENDER?'big':'small',modes:['clip','full']});}
