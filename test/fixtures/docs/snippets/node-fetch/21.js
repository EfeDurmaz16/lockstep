fetch('https://api.acme.dev:8443/v2/status', {
  headers: {
    Accept: 'application/json'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
