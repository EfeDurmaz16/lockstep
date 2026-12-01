import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.example.com/v1/search',
  params: {q: 'Zürich', lang: 'de'},
  headers: {Accept: 'application/json'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
