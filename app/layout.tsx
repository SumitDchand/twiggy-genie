import type { Metadata } from 'next'
import type { ReactNode } from 'react'

export const metadata: Metadata = {
  title: 'Twiggy Genie · AI food-ordering assistant',
  description: 'Order food by asking: an AI assistant that previews every order and waits for your yes. Simulated orders only.',
}

export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en"><body style={{ margin: 0 }}>{children}</body></html>
}
