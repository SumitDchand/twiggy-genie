import restaurants from '../../twiggy_genie_v1/restaurants.json'
import dishes from '../../twiggy_genie_v1/dishes.json'
import { inspectCatalog } from '@/db/seed-input'
import styles from './preview.module.css'
import Link from 'next/link'

// Server-only, static scaffold. No token, account or live availability is implied.
export default function Preview() {
  const catalog = inspectCatalog(restaurants, dishes)
  return (
    <main className={styles.page}>
      <div className={styles.sheet}>
        <header><strong>Twiggy Genie</strong><Link href="/account">Delivery profile →</Link></header>
        <h1>Six cities,<br /><em>{catalog.dishes.toLocaleString('en-IN')} dishes.</em></h1>
        <p>Explore the supplied restaurant list by city. Open counts reflect the
          dataset snapshot. Ordering and chat are still in development.</p>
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
      </div>
    </main>
  )
}
