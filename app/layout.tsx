import type { Metadata } from 'next'
import type { ReactNode } from 'react'

export const metadata: Metadata = {
  title: 'Twiggy Genie · Catalog preview',
  description: 'A first look at the supplied Twiggy restaurant catalog.',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body style={{ margin: 0 }}>{children}</body></html>
}
