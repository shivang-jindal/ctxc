// Package handler provides demo endpoints.
package handler

import "fmt"

// Ping responds to a ping request.
func Ping() error {
	fmt.Println("pong")
	return nil
}
