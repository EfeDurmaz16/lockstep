fetch('https://api.example.com/v1/pings', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({})
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
