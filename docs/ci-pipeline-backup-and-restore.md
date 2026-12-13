# CI: test, build, pack, deploy, backup and restore

## Why

The dev container has npm but no deploy key. The host has the deploy key but no
npm. Prepare, pack and deploy are therefore separate steps. The host deploy
contract only installs an image and an environment file; it does not know about
SQLite.

## Notes

- when restoring, the database data becomes part of the image.
  Treat the image like the database.
- The exporter refuses a snapshot without a `users` table or with no users, so
  an accidentally empty file cannot replace production.
- Seeds are applied only in production with a deploy revision, so a leftover
  `src/seed.sql` cannot restore a developer database.

## Pipeline

```text
(optional) ci/backup.ps1           pulls the current database into .backup
(optional) ci/deploy.sqlite        place a database file to restore during deploy

dev container:  ci/build.ps1       version -> test -> prepare seed
                  -> ci/test.ps1

host:           ci/deploy.ps1      pack -> upload -> health check
                  -> ci/pack.ps1   docker build -> pack -> increment ci/version.txt
```

A new `ci/build.ps1` run invalidates the previous pack, so deploy packs again
even when `ci/version.txt` is unchanged.

## Backup

`ci/backup.ps1` pulls `/srv/websites/haushalt/data/haushalt.sqlite` to
`.backup/yy-MM-ddTHH-mm-ss.sqlite` through the read-only backup account.

It copies the main database file only. SQLite `-wal` (shared-memory state) and `-shm` (committed transactions) files are not part of the backup.

A backup of only the main file is valid, but it can be missing the most recent
writes. Stop the app or run a checkpoint on the host if the backup must be
current. 


## Restore

1. Place a consistent snapshot at `ci/deploy.sqlite`.
2. Run `./ci/build.ps1` in the dev container to test and prepare the seed.
3. Run `./deploy.ps1` on the host; it packs if needed and uploads.

Deploy warns that the live database will be replaced.

After a successful deploy, `ci/deploy.ps1` removes `ci/deploy.sqlite` 
to keep the restore one-shot and prevent the next deploy from overwriting production again.

## Test

`ci/test.ps1` runs the Node test suite only. It never builds or packs.
`ci/build.ps1` calls it before preparing unless `-SkipTests` is used.

## Build

Run in the dev container:

```text
./ci/build.ps1
```

- Runs `ci/test.ps1` unless `-SkipTests` is used.
- Writes `.build/seed.txt` and `src/seed.sql` when a database snapshot is
  prepared.

When `ci/deploy.sqlite` exists, the build exports it to `src/seed.sql` and
records its hash in `.build/seed.txt`. See [Restore](#restore).


## Pack

Run on the host:

```text
./ci/pack.ps1
```

Pack requires a prepared build from `ci/build.ps1`. It needs `docker` and
`zstd`, but no npm.

- Builds the image and and compresses the archive.
- Increments `ci/version.txt` to the next patch.

## Deploy

Run on the host:

```text
./deploy.ps1
```

Deploy checks the `.build` is fresh or runs `ci/pack.ps1` to create it.

- `-NoCache` forces a re-pack. It requires a fresh prepared build.

Deploy uploads `website.json`, the image archive, its checksum and
`environment.env`, then triggers the host and checks the public `/healthz`
endpoint.

