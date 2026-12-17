export const runtime='nodejs';
export async function GET(){return Response.json({ok:true,service:'foxy-codelyrics',chunkSeconds:15,modes:['clip','full']});}
