fetch('https://api.example.com/v1/contacts', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    'first-name': 'Ada',
    'has space': true,
    class: 'x',
    default: 1
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
