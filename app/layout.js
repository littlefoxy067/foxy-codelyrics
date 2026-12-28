const title='🦊 FOXY CodeLyrics — Lyrics typed as JavaScript';
const description='Lyrics typed as big JavaScript, word-by-word in sync. Make a clip of the most-replayed part or the full song — parallel rendering, MP4 download. By FOXY TECH.';
const url='https://videeo.litfoxy.space';
export const metadata={
  metadataBase:new URL(url),
  title,
  description,
  keywords:['lyric video','code lyrics','FOXY','videeo','lyrics video generator','JavaScript lyrics'],
  authors:[{name:'FOXY TECH'}],
  creator:'FOXY TECH',
  alternates:{canonical:'/'},
  openGraph:{
    type:'website',
    url:url+'/',
    siteName:'FOXY CodeLyrics',
    title,
    description,
    locale:'en_US',
    images:[{url:'https://videeo.litfoxy.space/og.jpg',width:800,height:420,type:'image/jpeg',alt:'FOXY CodeLyrics - lyrics typed as JavaScript'}],
  },
  twitter:{
    card:'summary_large_image',
    title,
    description,
    creator:'@little_foxy067',
    images:['https://videeo.litfoxy.space/og.jpg'],
  },
  robots:{index:true,follow:true,googleBot:{index:true,follow:true,'max-image-preview':'large','max-snippet':-1}},
  icons:{icon:[{url:'/favicon.jpg',type:'image/jpeg',sizes:'192x192'}],apple:[{url:'/favicon.jpg',sizes:'192x192'}]},
};
export const viewport={themeColor:'#07080c',width:'device-width',initialScale:1};
export default function RootLayout({children}){return <html lang="en"><body>{children}</body></html>;}
