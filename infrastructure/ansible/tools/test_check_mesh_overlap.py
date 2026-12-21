import unittest
from check_mesh_overlap import validate

class MeshOverlapTests(unittest.TestCase):
    peers = ["10.203.77.1/32", "10.203.77.2/32"]

    def test_disjoint(self):
        validate(self.peers, ["172.17.0.0/16", "192.168.1.0/24", "fd00::/64"])

    def test_collision(self):
        for cidr in ["10.0.0.0/8", "10.203.77.2/32", "10.203.77.0/24"]:
            with self.subTest(cidr=cidr), self.assertRaises(ValueError):
                validate(self.peers, [cidr])

    def test_invalid(self):
        for peers in [["10.203.77.1/32"] * 2, ["8.8.8.8/32", self.peers[1]], ["10.203.77.0/24", self.peers[1]], ["fd00::1/128", self.peers[1]]]:
            with self.subTest(peers=peers), self.assertRaises(ValueError):
                validate(peers, ["172.17.0.0/16"])

    def test_bad_inventory(self):
        for cidr in ["0.0.0.0/0", "not-a-network"]:
            with self.subTest(cidr=cidr), self.assertRaises(ValueError):
                validate(self.peers, [cidr])

if __name__ == "__main__":
    unittest.main()
