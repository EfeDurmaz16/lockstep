# Synthetic. A Python CLI that calls the module-level SDK.
import click
import acme_sdk


@click.command()
@click.option("--email")
def create(email):
    customer = acme_sdk.Customer.create(email=email)
    click.echo(customer.id)
