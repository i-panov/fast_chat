package repository_test

import (
	"context"
	"path/filepath"
	"testing"
	"time"

	"fast_chat/model"
	"fast_chat/store"
	"fast_chat/store/repository"
)

// runRepositoryContract is implementation-agnostic: the SQLite test below
// calls it now, and a future PostgreSQL test can call the same function with
// repository.Repositories built from the PostgreSQL driver.
func runRepositoryContract(t *testing.T, repos *repository.Repositories) {
	t.Helper()
	ctx := context.Background()
	alice, err := repos.Users.CreateUser(ctx, "alice@contract.test", "alice_contract", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	bob, err := repos.Users.CreateUser(ctx, "bob@contract.test", "bob_contract", "localhost:8080", time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := repos.Users.GetUserByID(ctx, alice.ID); !ok {
		t.Fatal("created user not found")
	}
	if got := repos.Users.GetUsersFullByIDs(ctx, []string{alice.ID, bob.ID}); len(got) != 2 {
		t.Fatalf("full users = %d, want 2", len(got))
	}

	chat, err := repos.Chats.CreateChat(ctx, alice.ID, bob.ID, "")
	if err != nil {
		t.Fatal(err)
	}
	if _, ok := repos.Chats.GetChat(ctx, chat.ID); !ok {
		t.Fatal("created chat not found")
	}
	msg, created, err := repos.Messages.AddMessage(ctx, chat.ID, "", alice.ID, "Alice", "hello", "contract-msg", "", nil, false, "")
	if err != nil || !created {
		t.Fatalf("add message created=%v err=%v", created, err)
	}
	if _, err := repos.Messages.GetMessage(ctx, chat.ID, msg.ID); err != nil {
		t.Fatal(err)
	}
	if err := repos.Messages.SetMessageMentions(ctx, msg.ID, []string{bob.ID}); err != nil {
		t.Fatal(err)
	}
	if err := repos.Aliases.UpsertContactAlias(ctx, model.ContactAlias{OwnerID: alice.ID, ContactID: bob.ID, Ciphertext: "sealed"}); err != nil {
		t.Fatal(err)
	}
	aliases, err := repos.Aliases.ListContactAliases(ctx, alice.ID)
	if err != nil || len(aliases) != 1 || aliases[0].Ciphertext != "sealed" {
		t.Fatalf("aliases = %+v err=%v", aliases, err)
	}
	if err := repos.Aliases.DeleteContactAlias(ctx, alice.ID, bob.ID); err != nil {
		t.Fatal(err)
	}
}

func TestSQLiteRepositoriesContract(t *testing.T) {
	db, err := store.InitDB(context.Background(), filepath.Join(t.TempDir(), "repo-contract.db"))
	if err != nil {
		t.Fatal(err)
	}
	repos := store.New(db).Repositories()
	runRepositoryContract(t, &repos)
}
