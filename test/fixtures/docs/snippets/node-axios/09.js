import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/templates',
  headers: {'Content-Type': 'application/json'},
  data: {
    body: 'Hello {{name}}, it\'s ${amount} #{x}',
    price: '$5'
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
