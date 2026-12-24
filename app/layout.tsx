import type { Metadata } from 'next'
import type { ReactNode } from 'react'
// R36: design tokens and focus states shared by every page (component styles stay in CSS Modules).
import './global.css'
import { THEME_SCRIPT } from './theme.ts'

export const metadata: Metadata = {
  title: 'Twiggy Genie · AI food-ordering assistant',
  description: 'Order food by asking: an AI assistant that previews every order and waits for your yes. Simulated orders only.',
}

// R38: the inline script sets <html data-theme> from the saved choice (or the device setting) before the first
// paint, so dark mode never flashes white. suppressHydrationWarning: that attribute is set outside React on purpose.
export default function RootLayout({ children }: { children: ReactNode }) {
  return <html lang="en" suppressHydrationWarning>
    <head><script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} /></head>
    <body>{children}</body>
  </html>
}
