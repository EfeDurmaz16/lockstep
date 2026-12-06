fetch('https://api.example.com/v1/notes', {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    text: 'She said "hi"\nthen left\ttab',
    path: 'C:\\Users\\ada'
  })
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
