export const runtime='nodejs';
export async function GET(){return Response.json({ok:true,service:'foxy-codelyrics',chunkSeconds:6,modes:['chorus','clip','full']});}
