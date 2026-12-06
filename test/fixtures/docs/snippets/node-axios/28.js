import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/contacts',
  headers: {'Content-Type': 'application/json'},
  data: {
    'first-name': 'Ada',
    'has space': true,
    class: 'x',
    default: 1
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
