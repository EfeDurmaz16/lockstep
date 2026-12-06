fetch('https://api.example.com/v1/deep', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    a: {
      b: {
        c: {
          d: 'deep'
        }
      }
    },
    list: [[1, 2], [3]]
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
