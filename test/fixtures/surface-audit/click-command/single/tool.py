# Synthetic fixture written for Lockstep after the documentation pattern of pallets/click (BSD-3-Clause). No vendor text.
import click
import httpx


@click.command(name="sync")
@click.option("--dry-run", is_flag=True)
def main(dry_run):
    httpx.put("https://api.sync.example.test/v1/sync")


@click.group()
def admin():
    pass


@admin.command(name="purge-cache")
def purge():
    httpx.delete("https://api.sync.example.test/v1/cache")
