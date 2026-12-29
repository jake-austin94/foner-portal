# Weather

Each day's weather in the calendar and a worker's diary, with the next 7 days together above the month view on a computer. Website-only customers have no calendar, so theirs is at the bottom of the home page.

- **Place.** The phone asks for permission to use its location. Anyone who says no can type a town or postcode. It's rounded to about a kilometre and kept on that device only, until they change it.
- **Forecast.** The `weather` function (JWT verification **off**, it checks for a signed-in user itself) gets it from MET Norway, whose data is free for businesses under CC BY 4.0. The credit has to stay in the app. It's at the bottom of the Account page, which [their FAQ](https://docs.api.met.no/doc/FAQ) allows if the page is easy to find. Their terms need the app to name itself, not to ask again before the time they give, and stay under 20 requests a second.
- **Place names** come from postcodes.io.
- **Each day** covers 6am to 7pm: highest temperature, total rain, strongest wind (steady wind, not gusts).

No keys, no database changes. To go live: deploy `weather`, then merge.
