import axios from 'axios';

const options = {
  method: 'GET',
  url: 'https://api.acme.dev:8443/v2/status',
  headers: {Accept: 'application/json'}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
