/** The login Sosie reads the sample with: read-only, as it asks for on a real database. */
export const READER = 'sosie_reader'

const CUSTOMERS: [name: string, email: string, phone: string, city: string][] = [
  ['Kim Lindqvist', 'kim@lindqvist.example', '+46 70 555 01 42', 'Malmö'],
  ['Amara Okafor', 'amara.okafor@example.com', '+44 7700 900142', 'Leeds'],
  ['Tomasz Wieczorek', 't.wieczorek@example.org', '+48 555 010 277', 'Gdańsk'],
  ['Lucía Ferrando', 'lucia@ferrando.example', '+34 655 501 033', 'Valencia'],
  ['Henrik Aalto', 'henrik.aalto@example.net', '+358 50 555 0118', 'Tampere'],
  ['Noor Haddad', 'noor.haddad@example.com', '+31 6 5550 1290', 'Utrecht'],
  ['Marek Novotný', 'marek@novotny.example', '+420 601 555 019', 'Brno'],
  ['Priya Raman', 'priya.raman@example.org', '+91 98555 01764', 'Chennai'],
  ['Oliver Brandt', 'o.brandt@example.net', '+49 1555 0103', 'Bremen'],
  ['Giulia Marchetti', 'giulia@marchetti.example', '+39 355 501 0488', 'Verona'],
  ['Daniel Osei', 'daniel.osei@example.com', '+233 55 501 0925', 'Kumasi'],
  ['Sofie Claes', 'sofie.claes@example.org', '+32 455 50 10 61', 'Ghent'],
]
const PRODUCTS: [name: string, price: number][] = [
  ['Espresso machine', 749.2],
  ['Burr grinder', 189],
  ['Gooseneck kettle', 79.5],
  ['Pour-over set', 42.9],
  ['Paper filters', 6.4],
]

const text = (value: string) => `'${value.replaceAll("'", "''")}'`
const rows = (all: (string | number)[][]) => all.map((row) => `(${row.map((v) => (typeof v === 'number' ? v : text(v))).join(', ')})`).join(',\n')

/** A small web shop. Every person in it is made up; the orders follow from their number, the same on every machine. */
export const SEED = `
CREATE TYPE order_status AS ENUM ('paid', 'shipped', 'cancelled');
CREATE TABLE customers (
  id         int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  full_name  text NOT NULL,
  email      text NOT NULL UNIQUE,
  phone      text,
  city       text
);
CREATE TABLE products (
  id    int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name  text NOT NULL,
  price numeric(8, 2) NOT NULL
);
CREATE TABLE orders (
  id          int GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  customer_id int NOT NULL REFERENCES customers (id),
  product_id  int NOT NULL REFERENCES products (id),
  quantity    int NOT NULL,
  total       numeric(10, 2) NOT NULL,
  status      order_status NOT NULL,
  placed_at   timestamptz NOT NULL
);

INSERT INTO customers (full_name, email, phone, city) VALUES
${rows(CUSTOMERS)};
INSERT INTO products (name, price) VALUES
${rows(PRODUCTS)};
INSERT INTO orders (customer_id, product_id, quantity, total, status, placed_at)
SELECT customer, p.id, quantity, quantity * p.price, status::order_status, placed_at
FROM (
  SELECT n,
         CASE WHEN n < 3 THEN 1 ELSE 1 + n * 7 % ${CUSTOMERS.length} END AS customer,
         1 + (n - 1) * 3 % ${PRODUCTS.length} AS product,
         1 + n * 5 % 3 AS quantity,
         (ARRAY['paid', 'shipped', 'shipped', 'cancelled'])[1 + n % 4] AS status,
         timestamptz '2026-11-02 09:15:00+00' + n * interval '7 hours 23 minutes' AS placed_at
  FROM generate_series(1, 60) n
) made JOIN products p ON p.id = made.product
ORDER BY n;

CREATE ROLE ${READER} LOGIN;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${READER};
`

/** What the first look shows, from the database and through Sosie: a person with two orders, then another. */
export const FIRST_LOOK = `SELECT c.full_name, c.email, o.status, o.total
FROM orders o JOIN customers c ON c.id = o.customer_id
ORDER BY o.id LIMIT 3`
