fetch('https://api.example.com/v1/carts', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    lines: [{
      id: 'l1',
      qty: 1,
      tags: ['red', 'xl']
    }, {
      id: 'l2',
      qty: 3,
      tags: []
    }]
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
