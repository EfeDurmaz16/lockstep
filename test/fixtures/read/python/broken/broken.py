# Synthetic fixture for the walker: a file with a syntax error in the middle.
import requests


def before():
    return requests.get("/before")


def broken(:
    pass


def after():
    return requests.get("/after")
