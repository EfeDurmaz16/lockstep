fetch('https://api.example.com/v1/invoices?status=open&limit=5', {
  headers: {
    Accept: 'application/json',
    'User-Agent': 'docs-example/1.0'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
