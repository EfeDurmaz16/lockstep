import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/pings',
  headers: {'Content-Type': 'application/json'},
  data: {}
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
