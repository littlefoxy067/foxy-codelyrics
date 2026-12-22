const title='🦊 FOXY CodeLyrics — Lyrics typed as JavaScript';
const description='Lyrics typed as big JavaScript, word-by-word in sync. Make a 30s clip or the full song — parallel rendering, MP4 download. By FOXY TECH.';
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
    url,
    siteName:'FOXY CodeLyrics',
    title,
    description,
    locale:'en_US',
  },
  twitter:{
    card:'summary_large_image',
    title,
    description,
    creator:'@little_foxy067',
  },
  robots:{index:true,follow:true},
};
export const viewport={themeColor:'#07080c',width:'device-width',initialScale:1};
export default function RootLayout({children}){return <html lang="en"><body>{children}</body></html>;}
