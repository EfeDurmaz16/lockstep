# Excerpt of stripe/stripe-python at a970e4aa5d816e6a9618157d46e87e9bbd2c4896 (17.0.0), MIT license.
# stripe/_util.py lines 362-364.
def sanitize_id(id):
    quotedId = quote_plus(id)
    return quotedId
