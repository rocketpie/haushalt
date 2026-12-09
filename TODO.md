# On-Hold

- Layout-/iPhone-Rendering für den Coding-Agent prüfbar machen.
  Erst sinnvoll mit Playwright und Device-Emulation. Bis dahin nicht einplanen.

- Dev-Container: PowerShell (`pwsh`) ergänzen, damit `ci/*.ps1` lokal
  ausführbar und prüfbar sind.

- Assistant-Tool-Calling: Favoriten, Kaufhistorie und ggf. To-dos als Tools
  statt als Vorab-Kontext. Voraussetzung für die Favoriten-Abfrage durch den
  Agenten. Mock-Provider und Tests berücksichtigen.

# TODO

- Deploy: Server- und Key-Namen aus `~/.homelab/website.json` lesen,
 statt sie als Skriptparameter zu übergeben.
 (hostname, deploy-key-name)

- ci/backup.ps1
  use this guide to implement a backup pull from the host. 
  use the same `~/.homelab/website.json` (but backup-key-name)
  save the backup as .backup/yy-MM-ddTHH-mm-ss.sqlite

Guide:
---
# Website backup key

Use this account from the backup host to pull website data read-only from
`gateway1`.

| Item | Value |
| --- | --- |
| SSH user | `website-backup` |
| SSH key | private key paired with this account, provided by the host operator |
| Readable root | `/srv/websites` |
| Data path | `/srv/websites/<name>/data` |
| Transport | `rsync` over SSH |

The key is restricted to read-only `rsync` below the readable root. It cannot
open a shell, run Docker, or write to the host.

## Pull

```bash
rsync -az --delete --numeric-ids \
  -e 'ssh -i <website-backup-key> -o IdentitiesOnly=yes -o StrictHostKeyChecking=accept-new' \
  website-backup@v22017022792944432.nicesrv.de:<name>/data/ \
  <backup-dir>/<name>/
```

Use `rsync -avn` for a dry run. The remote path is relative to the readable
root because the key is restricted with `rrsync`.

## Permissions

The backup account gets a read-only ACL on each website data directory. New
files inherit it. Websites must write group-readable files such as `0640`; a
`0600` file masks the ACL and is not backed up.

## Restore

This key is read-only. Restore is a separate host-operator procedure.
---
