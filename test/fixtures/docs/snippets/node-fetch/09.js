fetch('https://api.example.com/v1/templates', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    body: 'Hello {{name}}, it\'s ${amount} #{x}',
    price: '$5'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
