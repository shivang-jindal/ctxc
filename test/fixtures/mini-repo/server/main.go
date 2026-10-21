// Command mini runs the demo server.
package main

import (
	"fmt"

	"example.com/minirepo/server/handler"
)

// Server wires the demo handler.
type Server struct {
	Name string
}

// Start boots the server.
func (s *Server) Start() error {
	fmt.Println("starting", s.Name)
	return handler.Ping()
}

func main() {
	srv := &Server{Name: "mini"}
	_ = srv.Start()
}
