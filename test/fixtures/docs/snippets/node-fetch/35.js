fetch('https://api.example.com/v1/notes', {
  method: 'POST',
  headers: {
    'Content-Type': 'text/plain'
  },
  body: 'line one\nline two'
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
