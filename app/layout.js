const title='🦊 FOXY CodeLyrics — Lyrics typed as JavaScript';
const description='Lyrics typed as big JavaScript, word-by-word in sync. Make a Clip of the most-loved part or the full song — MP4 download. By FOXY TECH.';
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
    images:[{url:'https://videeo.litfoxy.space/og.png',width:1200,height:630,type:'image/png',alt:'FOXY CodeLyrics - lyrics typed as JavaScript'}],
  },
  twitter:{
    card:'summary_large_image',
    title,
    description,
    creator:'@little_foxy067',
    images:['https://videeo.litfoxy.space/og.png'],
  },
  robots:{index:true,follow:true,googleBot:{index:true,follow:true,'max-image-preview':'large','max-snippet':-1}},
  manifest:'/manifest.webmanifest',
  icons:{icon:[{url:'/favicon.ico',type:'image/x-icon',sizes:'48x48'},{url:'/icon-48.png',type:'image/png',sizes:'48x48'},{url:'/icon-96.png',type:'image/png',sizes:'96x96'},{url:'/icon-192.png',type:'image/png',sizes:'192x192'}],apple:[{url:'/apple-touch-icon.png',type:'image/png',sizes:'180x180'}]},
};
export const viewport={themeColor:'#07080c',width:'device-width',initialScale:1};
const jsonLd={'@context':'https://schema.org','@graph':[{'@type':'WebSite',name:'FOXY CodeLyrics',url:url+'/',description},{'@type':'Organization',name:'FOXY TECH',url:'https://litfoxy.space/',logo:url+'/icon-192.png'}]};
export default function RootLayout({children}){return <html lang="en"><body><script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify(jsonLd)}}/>{children}</body></html>;}
