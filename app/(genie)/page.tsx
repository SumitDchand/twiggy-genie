import restaurants from '../../twiggy_genie_v1/restaurants.json'
import dishes from '../../twiggy_genie_v1/dishes.json'
import { inspectCatalog } from '@/db/seed-input'
import styles from './preview.module.css'
import Link from 'next/link'
import { ThemeToggle } from '../ThemeToggle.tsx'

const features = [
  ['Ask in plain words', 'English or a little Hinglish: “veg biryani under ₹300”, “kam teekha paneer”. Genie asks when something is unclear.'],
  ['You approve every order', 'Genie shows a preview with items, total and ETA. Nothing is placed until you say yes, and orders above ₹2,000 need a second yes.'],
  ['Your restrictions come first', 'Diet and allergen tags from your profile filter results. Menu tags cannot verify every ingredient, so Genie never calls a dish safe.'],
  ['Works with other assistants', 'The same tools are available over MCP, with the same confirmation rules.'],
]

// Server-only. Counts come from the supplied dataset snapshot; orders are simulated, never real.
export default function Home() {
  const catalog = inspectCatalog(restaurants, dishes)
  return (
    <main className={styles.page}>
      <header className={styles.bar}>
        <Link href="/" className={styles.brand}><span aria-hidden="true">✳</span> <b className={styles.name}>Twiggy Genie</b></Link>
        <div className={styles.end}>
          <nav aria-label="Main"><Link href="/genie">Genie</Link><Link href="/account">Delivery profile</Link></nav>
          <ThemeToggle />
        </div>
      </header>
      <div className={styles.sheet}>
        <section className={styles.hero}>
          <p className={styles.label}>AI food-ordering assistant · simulated orders</p>
          <h1>Order dinner by <em>just asking.</em></h1>
          <p>Tell Genie what you feel like, your budget and how fast you need it. It searches{' '}
            {catalog.restaurants.toLocaleString('en-IN')} restaurants and {catalog.dishes.toLocaleString('en-IN')} dishes,
            builds your cart and waits for your yes.</p>
          <div className={styles.cta}>
            <Link href="/genie" className={styles.primary}>Open Genie</Link>
            <Link href="/account" className={styles.secondary}>Sign in or create a profile</Link>
          </div>
        </section>
        <ul className={styles.features}>
          {features.map(([title, text]) => <li key={title}><strong>{title}</strong><p>{text}</p></li>)}
        </ul>
        <table>
          <caption>Restaurant coverage</caption>
          <thead><tr><th scope="col">City</th><th scope="col">Open</th><th scope="col">Total</th></tr></thead>
          <tbody>
            {catalog.cities.map(({city, restaurants: count, closed}) => (
              <tr key={city}>
                <th scope="row">{city}</th><td>{count - closed}</td><td>{count}</td>
              </tr>
            ))}
          </tbody>
          <tfoot><tr>
            <th scope="row">All cities</th>
            <td>{catalog.restaurants - catalog.closed}</td><td>{catalog.restaurants}</td>
          </tr></tfoot>
        </table>
        <p className={styles.fine}>Open counts reflect the dataset snapshot. Orders are simulated; no payment is taken.</p>
      </div>
    </main>
  )
}
