---
title: Backing up databases
description: Dump a database to a file, then back up the file, with the standalone container
order: 8
---

A database keeps writing to its files while it runs. Backing up those files directly copies them at slightly different moments, and the result often will not start, or starts with damaged data. The standalone container cannot pause your database, so back it up in two steps:

1. **Dump** the database to a file with its own tool, such as `pg_dump` or `mysqldump`. A dump is a consistent copy, taken at one moment, that you can load back in later.
2. **Back up** the folder holding the dumps like any other folder.

Immich is the exception: the [Immich integration](/getting-started/immich) dumps its database for you at the start of every backup.

## Set up a dump folder

Pick a folder on the host for dumps, mount it into the container, and add it to a backup:

```bash
sudo mkdir -p /srv/db-dumps
```

```yaml
services:
  backups:
    volumes:
      - /srv/db-dumps:/source/db-dumps:ro
```

Then in the app, open the backup's **Configure** and add `/source/db-dumps` under **Backup Paths**. Leave the database's own data folder out.

The dump files must be readable by the user the app runs as, `1000` unless you set [`PUID` and `PGID`](/getting-started/standalone#file-permissions).

Keep dumps uncompressed. Your backups are already compressed, and an uncompressed dump changes only where the data changed, so each night uploads little more than the parts of the file around the rows that changed. A gzipped dump looks entirely different every time and is uploaded in full every night.

## Dump, then back up

The most reliable approach is one script that writes the dump and then starts the backup, so the backup always runs after a finished dump. It starts the backup through the app's API, which needs an [API key](/guides/api-keys).

Find the ID of the backup that covers `/source/db-dumps`:

```bash
curl -s http://localhost:22676/api/futo-backups/repository \
  -H "Authorization: Bearer $FUTO_BACKUPS_API_KEY" | jq '.repositories[] | {id, name}'
```

### PostgreSQL

For PostgreSQL running in a container named `postgres`:

```bash
#!/bin/sh
set -eu

DUMPS=/srv/db-dumps
BACKUP_ID=0b6f...   # from the call above

docker exec postgres pg_dumpall -U postgres > "$DUMPS/postgres.sql.partial"
mv "$DUMPS/postgres.sql.partial" "$DUMPS/postgres.sql"

curl -fsS -X POST "http://localhost:22676/api/futo-backups/repository/$BACKUP_ID" \
  -H "Authorization: Bearer $FUTO_BACKUPS_API_KEY"
```

`pg_dumpall` dumps every database on the server along with users and permissions. To dump one database, use `pg_dump -U postgres mydb` instead. Do not add `-t` to `docker exec`: it can alter the dump on its way out.

To restore, load the file into an empty server:

```bash
docker exec -i postgres psql -U postgres < postgres.sql
```

### MySQL and MariaDB

For MySQL running in a container named `mysql`, whose root password is in its `MYSQL_ROOT_PASSWORD` variable:

```bash
#!/bin/sh
set -eu

DUMPS=/srv/db-dumps
BACKUP_ID=0b6f...   # from the call above

docker exec mysql sh -c 'exec mysqldump --all-databases --single-transaction --routines --events -uroot -p"$MYSQL_ROOT_PASSWORD"' \
  > "$DUMPS/mysql.sql.partial"
mv "$DUMPS/mysql.sql.partial" "$DUMPS/mysql.sql"

curl -fsS -X POST "http://localhost:22676/api/futo-backups/repository/$BACKUP_ID" \
  -H "Authorization: Bearer $FUTO_BACKUPS_API_KEY"
```

On MariaDB the tools are called `mariadb-dump` and `mariadb`, and the variable is `MARIADB_ROOT_PASSWORD`. `--single-transaction` gives a consistent dump of InnoDB tables without locking them; tables using other engines such as MyISAM are not covered by it.

To restore:

```bash
docker exec -i mysql sh -c 'exec mysql -uroot -p"$MYSQL_ROOT_PASSWORD"' < mysql.sql
```

### Run it every night

Save the script, make it executable, and run it from the host's cron, with the API key in the environment:

```
30 2 * * *  FUTO_BACKUPS_API_KEY=fbk_... /usr/local/bin/dump-and-backup.sh
```

The script starts the backup itself, so do not also put that backup in a [schedule](/guides/schedules).

Writing the dump to a `.partial` file and renaming it at the end means a backup never picks up a half-written dump, and a failed dump leaves the previous good one in place. `set -e` stops the script before the backup if the dump fails, so check cron's mail or log for failures.

## Without an API key

If you would rather not use the API, run only the dump part of the script from cron, and give the backup a [schedule](/guides/schedules) that starts well after the dump normally finishes. For example, dump at 02:00 and back up at 03:00. Allow for the dump taking longer as the database grows, and keep both in the same time zone: cron uses the host's, schedules use the container's [`TZ`](/getting-started/standalone#time-zone).

## Stopping the database instead

A database that is stopped is not writing, so backing up its data folder while it is down is safe. If a short outage every night is acceptable, stopping the database container, running the backup and starting it again also works. Dumps avoid the downtime, and are easier to restore into a newer version of the database.
