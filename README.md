# LWS server on Heroku

A [Linked Web Storage](https://www.w3.org/groups/wg/lws/) (LWS) server with its
own accounts, for the Ponder Source apps. It is the
[Community Solid Server](https://github.com/CommunitySolidServer/CommunitySolidServer)
with the LWS support of [jeswr](https://github.com/jeswr/CommunitySolidServer),
so Solid apps can use the same storage. LWS is still a draft, and this server is
an experiment: keep a copy of anything you cannot lose.

Heroku empties the disk of an app at every restart, at least once a day. This
server therefore keeps documents, accounts and signing keys in Postgres
(`src/PostgresDataAccessor.ts`).

## Put it on Heroku

1. [Create an app from this repository](https://dashboard.heroku.com/new?template=https://github.com/pondersource/lws-server-heroku). `app.json` asks for a Basic dyno and the
   Postgres plan Essential-0, together about $12 a month.
2. Set `BASE_URL` to the address people will use. Choose it once: it is part of
   every account and storage.
3. Add that domain to the app (Settings, Domains) and point a CNAME record at
   the DNS target that Heroku shows, without a proxy in between.
4. Set `SIGNUP` to `open`, make your account and storage at
   `<BASE_URL>.account/`, and set it back to `closed`.

| Setting | |
| --- | --- |
| `BASE_URL` | Public address, such as `https://lws.example.org/` |
| `SIGNUP` | `closed` (default) or `open`. When it is closed, the sign-in page still shows a "Sign up" link, which does not work. |
| `DATABASE_URL` | Set by Heroku Postgres |
| `LOG_LEVEL` | `info` (default), `warn`, `error` or `debug` |

**Switch it off and on** by turning the `web` dyno off and on under Resources.
Nothing is lost, and the dyno costs nothing while it is off. The database keeps
costing $5 a month. Removing the database deletes everything.

## Limits

- One dyno only. Locks are in memory, so two at the same time can lose data.
- A document can be at most 10 MB. Essential-0 holds 1 GB for everyone together.
- The server sends no email, so a forgotten password cannot be reset.
- It answers on https only. The same address with http gives an error.
- It needs about 435 MB of the 512 MB of a Basic dyno, and took 10 seconds to
  start on a computer with 4 cores. Heroku stops an app that takes more than 60
  seconds. If that happens, raise the limit at
  <https://tools.heroku.support/limits/boot_timeout>.

## Let an app sign in

The app needs a public client ID: a JSON file on its own site that names the
addresses people may return to. Webmarks has an example in
`public/lws-client.json`. Give the widget of remoteStorage.js:

```js
lwsOpenID: {
  issuer: 'https://lws.example.org/',        // the same as BASE_URL
  clientId: 'https://app.example/lws-client.json',
  redirectUri: 'https://app.example/',       // listed in that file
  idTokenSigningAlg: 'ES256'
}
```

## Develop

Node.js 22 and a local Postgres.

```sh
npm install && npm run build
BASE_URL=http://localhost:3000/ DATABASE_URL=postgres://user:password@localhost/lws SIGNUP=open npm start
TEST_DATABASE_URL=postgres://user:password@localhost/postgres npm test   # the user must be allowed to create databases
```

`vendor/` holds the server as built from jeswr/CommunitySolidServer at
`ef6d664f1253662cbfcb0f1786fe45d32849e067` (`npm ci --ignore-scripts && npm run
build && npm pack --ignore-scripts`), because that version is not on npm. It is
the version that the LWS tests of our remoteStorage.js use. The separate plugin
at jeswr/LinkedWebStorage does not work with our apps yet: at `a2627f54` it has
no `/.well-known/oauth-protected-resource`, which remoteStorage.js needs.

## License

[MIT](LICENSE). The Community Solid Server in `vendor/` is also MIT, with its
own notice in `vendor/LICENSE-community-server.md`.
