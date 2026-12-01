fetch('https://api.example.com/v1/measurements', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    value: 3.14,
    delta: -2,
    zero: 0,
    big: 15000000000
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
