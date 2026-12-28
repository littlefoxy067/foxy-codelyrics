import {ImageResponse} from 'next/og';
export const runtime='edge';
export const dynamic='force-static';
export function GET(){
  return new ImageResponse(
    <div style={{width:'100%',height:'100%',display:'flex',flexDirection:'column',justifyContent:'center',padding:'80px',backgroundColor:'#07080c',backgroundImage:'radial-gradient(900px 500px at 85% -10%, rgba(255,122,24,0.35), transparent 60%)',color:'#f5f5f7',fontFamily:'monospace'}}>
      <div style={{fontSize:34,letterSpacing:6,color:'#9b9ba5',display:'flex'}}>FOXY TECH</div>
      <div style={{fontSize:92,fontWeight:800,lineHeight:1.05,marginTop:28,display:'flex',flexDirection:'column'}}>
        <span>Lyrics, typed</span>
        <span style={{color:'#ff7a18'}}>as JavaScript.</span>
      </div>
      <div style={{fontSize:32,color:'#addb67',marginTop:36,display:'flex'}}>{'lyrics.type("your favourite line")'}</div>
      <div style={{fontSize:26,color:'#9b9ba5',marginTop:24,display:'flex'}}>most-replayed clip or full song - word-by-word in sync</div>
    </div>,
    {width:1200,height:630,headers:{'Content-Type':'image/png','Cache-Control':'public, max-age=31536000, immutable'}}
  );
}
