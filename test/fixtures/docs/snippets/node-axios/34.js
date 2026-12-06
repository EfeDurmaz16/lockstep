import axios from 'axios';

const options = {
  method: 'POST',
  url: 'https://api.example.com/v1/carts',
  headers: {'Content-Type': 'application/json'},
  data: {
    lines: [{
      id: 'l1',
      qty: 1,
      tags: ['red', 'xl']
    }, {
      id: 'l2',
      qty: 3,
      tags: []
    }]
  }
};

try {
  const { data } = await axios.request(options);
  console.log(data);
} catch (error) {
  console.error(error);
}
