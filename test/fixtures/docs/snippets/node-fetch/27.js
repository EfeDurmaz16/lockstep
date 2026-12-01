fetch('https://api.example.com/v1/search?q=Z%C3%BCrich&lang=de', {
  headers: {
    Accept: 'application/json'
  }
})
  .then(res => res.text())
  .then(text => console.log(text))
  .catch(err => console.error(err));
