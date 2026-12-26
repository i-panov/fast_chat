package service

import (
	"sync"
	"testing"

	"gorm.io/gorm"

	"fast_chat/store"
)

// testStoreRegistry lets package tests reach the raw SQLite handle for race
// and failure simulation while production code only sees repositories.
var testStoreRegistry sync.Map

func registerTestStore(t *testing.T, svc *Service, st *store.Store) *Service {
	t.Helper()
	testStoreRegistry.Store(svc, st)
	t.Cleanup(func() { testStoreRegistry.Delete(svc) })
	return svc
}

func (s *Service) testDB() *gorm.DB {
	stored, ok := testStoreRegistry.Load(s)
	if !ok {
		panic("testDB called on a service without a registered store")
	}
	return stored.(*store.Store).DB()
}
