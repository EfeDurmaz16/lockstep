import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.example.com/v1/invoices',
  params: {status: 'open', limit: '5'},
  headers: {Accept: 'application/json', 'User-Agent': 'docs-example/1.0'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
